import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  uploadStoredFile,
  deleteStoredObject,
  verifyStoredObject
} from "./storage.service.js";

const MAX_EVIDENCE_BYTES = 25 * 1024 * 1024;
const MAX_REFERENCE_LENGTH = 200;
const MAX_DESTINATION_LENGTH = 300;
const MAX_NOTES_LENGTH = 2000;

export class SigningFilingError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "SigningFilingError";
    this.code = code;
  }
}

function requiredText(value, field, maxLength) {
  if (typeof value !== "string") {
    throw new SigningFilingError("INVALID_INPUT", `${field} is required.`);
  }

  const result = value.trim();

  if (!result || result.length > maxLength) {
    throw new SigningFilingError("INVALID_INPUT", `${field} is invalid.`);
  }

  return result;
}

function optionalNotes(value) {
  if (value === undefined || value === null || value === "") return null;

  if (typeof value !== "string" || value.length > MAX_NOTES_LENGTH) {
    throw new SigningFilingError("INVALID_INPUT", "Filing notes are invalid.");
  }

  return value.trim() || null;
}

async function calculateSha256(filePath) {
  const hash = createHash("sha256");

  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }

  return hash.digest("hex");
}

async function validateEvidence(document) {
  if (
    !document?.path ||
    document.mimetype !== "application/pdf" ||
    !Number.isSafeInteger(document.size) ||
    document.size < 5 ||
    document.size > MAX_EVIDENCE_BYTES
  ) {
    throw new SigningFilingError(
      "INVALID_EVIDENCE",
      "A PDF filing-evidence document no larger than 25 MB is required."
    );
  }

  const stream = createReadStream(document.path, { start: 0, end: 4 });
  let header = Buffer.alloc(0);

  for await (const chunk of stream) {
    header = Buffer.concat([header, chunk]);
  }

  if (header.length !== 5 || header.toString("ascii") !== "%PDF-") {
    throw new SigningFilingError(
      "INVALID_EVIDENCE",
      "The filing-evidence upload is not a valid PDF."
    );
  }

  return {
    sizeBytes: document.size,
    sha256: await calculateSha256(document.path)
  };
}

function assertDistributionReadiness(envelope) {
  const participants = envelope.participants ?? [];
  const deliveries = envelope.deliveries ?? [];

  if (participants.length === 0) {
    throw new SigningFilingError(
      "SIGNERS_INCOMPLETE",
      "The envelope has no signatories."
    );
  }

  for (const participant of participants) {
    if (
      participant.status !== "CLOSED" ||
      !participant.signedAt ||
      !participant.email
    ) {
      throw new SigningFilingError(
        "SIGNERS_INCOMPLETE",
        "Every signatory must have completed signing before filing."
      );
    }

    const participantDeliveries = deliveries.filter(
      (delivery) =>
        delivery.purpose === "FINAL_DISTRIBUTION" &&
        delivery.recipientParticipantId === participant.id
    );

    const ready =
      participantDeliveries.length > 0 &&
      participantDeliveries.every((delivery) =>
        ["SENT", "DELIVERED"].includes(delivery.status)
      );

    if (!ready) {
      throw new SigningFilingError(
        "DISTRIBUTION_INCOMPLETE",
        "Final distribution must be sent or delivered to every signatory before filing."
      );
    }
  }

  if (
    !envelope.finalStorageKey ||
    !envelope.finalSha256 ||
    !envelope.finalisedAt
  ) {
    throw new SigningFilingError(
      "FINAL_DOCUMENT_UNAVAILABLE",
      "The final signed document is not ready for filing."
    );
  }
}

async function loadFilingEnvelope(tx, organizationId, envelopeId) {
  const envelope = await tx.signingEnvelope.findFirst({
    where: { id: envelopeId, organizationId },
    include: {
      participants: {
        select: {
          id: true,
          email: true,
          status: true,
          signedAt: true
        }
      },
      deliveries: {
        where: { purpose: "FINAL_DISTRIBUTION" },
        select: {
          id: true,
          purpose: true,
          recipientParticipantId: true,
          status: true
        }
      },
      filingRecord: true,
      documentGovernanceWorkflow: {
        select: { id: true, status: true }
      }
    }
  });

  if (!envelope) {
    throw new SigningFilingError("NOT_FOUND", "Signing envelope not found.");
  }

  return envelope;
}

async function withSerializableRetries(prismaClient, operation, maxRetries = 3) {
  for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
    try {
      return await prismaClient.$transaction(
        operation,
        { isolationLevel: "Serializable" }
      );
    } catch (error) {
      if (error?.code === "P2034" && attempt < maxRetries) continue;
      throw error;
    }
  }

  throw new SigningFilingError(
    "TRANSACTION_RETRIES_EXHAUSTED",
    "The filing operation could not be completed after retrying."
  );
}

export async function startSigningFiling({
  organizationId,
  envelopeId,
  startedById,
  prismaClient,
  maxTransactionRetries = 3
}) {
  if (!prismaClient) {
    throw new SigningFilingError(
      "DATABASE_REQUIRED",
      "A database client is required."
    );
  }

  organizationId = requiredText(organizationId, "Organisation ID", 128);
  envelopeId = requiredText(envelopeId, "Envelope ID", 128);
  startedById = requiredText(startedById, "Submitting user ID", 128);

  return withSerializableRetries(
    prismaClient,
    async (tx) => {
      const envelope = await loadFilingEnvelope(
        tx,
        organizationId,
        envelopeId
      );

      if (
        envelope.status === "EFILING_PENDING" &&
        envelope.filingRecord?.status === "IN_PROGRESS"
      ) {
        return {
          envelopeId: envelope.id,
          envelopeStatus: envelope.status,
          filingRecord: envelope.filingRecord,
          alreadyStarted: true
        };
      }

      if (!["SIGNED", "DISTRIBUTED"].includes(envelope.status)) {
        throw new SigningFilingError(
          "INVALID_ENVELOPE_STATUS",
          "The envelope must be signed and ready for distribution before filing."
        );
      }

      if (
        envelope.filingRecord &&
        envelope.filingRecord.status !== "PENDING"
      ) {
        throw new SigningFilingError(
          "FILING_ALREADY_STARTED",
          "The existing filing record cannot be started again."
        );
      }

      assertDistributionReadiness(envelope);

      const now = new Date();

      if (envelope.status === "SIGNED") {
        await tx.signingEnvelope.update({
          where: { id: envelope.id },
          data: { status: "DISTRIBUTED" }
        });

        await tx.signingWorkflowEvent.create({
          data: {
            envelopeId: envelope.id,
            actorId: startedById,
            eventType: "FINAL_DISTRIBUTION_COMPLETED",
            fromStatus: "SIGNED",
            toStatus: "DISTRIBUTED",
            reason: "All signatories have a sent or delivered final distribution."
          }
        });
      }

      const filingRecord = envelope.filingRecord
        ? await tx.filingRecord.update({
            where: { envelopeId: envelope.id },
            data: { status: "IN_PROGRESS" }
          })
        : await tx.filingRecord.create({
            data: {
              envelopeId: envelope.id,
              status: "IN_PROGRESS"
            }
          });

      await tx.signingEnvelope.update({
        where: { id: envelope.id },
        data: { status: "EFILING_PENDING" }
      });

      await tx.signingWorkflowEvent.create({
        data: {
          envelopeId: envelope.id,
          actorId: startedById,
          eventType: "EFILING_STARTED",
          fromStatus: "DISTRIBUTED",
          toStatus: "EFILING_PENDING"
        }
      });

      if (envelope.documentGovernanceWorkflow) {
        await tx.documentGovernanceEvent.create({
          data: {
            workflowId: envelope.documentGovernanceWorkflow.id,
            actorUserId: startedById,
            eventType: "EFILING_STARTED",
            metadata: {
              envelopeId: envelope.id,
              filingRecordId: filingRecord.id,
              startedAt: now.toISOString()
            }
          }
        });
      }

      return {
        envelopeId: envelope.id,
        envelopeStatus: "EFILING_PENDING",
        filingRecord,
        alreadyStarted: false
      };
    },
    maxTransactionRetries
  );
}

export async function completeSigningFiling({
  organizationId,
  envelopeId,
  filedById,
  filingReference,
  filingDestination,
  notes = null,
  evidenceDocument,
  prismaClient,
  storageClient = {
    uploadStoredFile,
    deleteStoredObject,
    verifyStoredObject
  },
  maxTransactionRetries = 3
}) {
  if (!prismaClient) {
    throw new SigningFilingError(
      "DATABASE_REQUIRED",
      "A database client is required."
    );
  }

  if (
    !storageClient ||
    typeof storageClient.uploadStoredFile !== "function" ||
    typeof storageClient.deleteStoredObject !== "function" ||
    typeof storageClient.verifyStoredObject !== "function"
  ) {
    throw new SigningFilingError(
      "STORAGE_REQUIRED",
      "Document storage services are required."
    );
  }

  organizationId = requiredText(organizationId, "Organisation ID", 128);
  envelopeId = requiredText(envelopeId, "Envelope ID", 128);
  filedById = requiredText(filedById, "Submitting user ID", 128);
  filingReference = requiredText(
    filingReference,
    "Filing reference",
    MAX_REFERENCE_LENGTH
  );
  filingDestination = requiredText(
    filingDestination,
    "Filing destination",
    MAX_DESTINATION_LENGTH
  );
  notes = optionalNotes(notes);

  const evidence = await validateEvidence(evidenceDocument);
  const evidenceStorageKey =
    `org/${organizationId}/signing/filing-evidence/${envelopeId}/${randomUUID()}`;

  let uploadAttempted = false;

  try {
    uploadAttempted = true;

    await storageClient.uploadStoredFile({
      key: evidenceStorageKey,
      filePath: evidenceDocument.path,
      contentType: "application/pdf",
      metadata: {
        sha256: evidence.sha256,
        purpose: "signing-filing-evidence",
        organizationid: organizationId
      }
    });

    await storageClient.verifyStoredObject({
      key: evidenceStorageKey,
      expectedSize: evidence.sizeBytes,
      expectedContentType: "application/pdf",
      expectedChecksum: evidence.sha256
    });

    const result = await withSerializableRetries(
      prismaClient,
      async (tx) => {
        const envelope = await loadFilingEnvelope(
          tx,
          organizationId,
          envelopeId
        );

        if (
          envelope.status !== "EFILING_PENDING" ||
          envelope.filingRecord?.status !== "IN_PROGRESS"
        ) {
          throw new SigningFilingError(
            "FILING_NOT_IN_PROGRESS",
            "The envelope does not have an active filing record."
          );
        }

        assertDistributionReadiness(envelope);

        const now = new Date();

        const filingRecord = await tx.filingRecord.update({
          where: { envelopeId: envelope.id },
          data: {
            status: "FILED",
            filedById,
            filingReference,
            filingDestination,
            evidenceStorageKey,
            evidenceSha256: evidence.sha256,
            notes,
            submittedAt: now,
            filedAt: now
          }
        });

        await tx.signingEnvelope.update({
          where: { id: envelope.id },
          data: { status: "FILED" }
        });

        await tx.signingWorkflowEvent.create({
          data: {
            envelopeId: envelope.id,
            actorId: filedById,
            eventType: "EFILING_RECORDED",
            fromStatus: "EFILING_PENDING",
            toStatus: "FILED",
            metadata: {
              filingRecordId: filingRecord.id,
              filingReference,
              filingDestination,
              evidenceSha256: evidence.sha256
            }
          }
        });

        await tx.signingEnvelope.update({
          where: { id: envelope.id },
          data: { status: "CLOSED" }
        });

        await tx.signingWorkflowEvent.create({
          data: {
            envelopeId: envelope.id,
            actorId: filedById,
            eventType: "SIGNING_CASE_CLOSED",
            fromStatus: "FILED",
            toStatus: "CLOSED",
            reason: "Filing evidence and reference have been recorded."
          }
        });

        if (envelope.documentGovernanceWorkflow) {
          const workflow = envelope.documentGovernanceWorkflow;

          if (["CANCELLED", "REJECTED"].includes(workflow.status)) {
            throw new SigningFilingError(
              "GOVERNANCE_WORKFLOW_CLOSED",
              "The linked governance workflow cannot be completed."
            );
          }

          await tx.documentGovernanceWorkflow.update({
            where: { id: workflow.id },
            data: {
              status: "COMPLETED",
              approvedAt: workflow.status === "APPROVED" ? now : undefined
            }
          });

          await tx.documentGovernanceEvent.create({
            data: {
              workflowId: workflow.id,
              actorUserId: filedById,
              eventType: "EFILING_COMPLETED",
              metadata: {
                envelopeId: envelope.id,
                filingRecordId: filingRecord.id,
                filingReference,
                filingDestination,
                evidenceSha256: evidence.sha256,
                completedAt: now.toISOString()
              }
            }
          });
        }

        return {
          envelopeId: envelope.id,
          envelopeStatus: "CLOSED",
          filingRecord
        };
      },
      maxTransactionRetries
    );

    return result;
  } catch (error) {
    if (uploadAttempted) {
      await storageClient.deleteStoredObject({
        key: evidenceStorageKey
      }).catch((cleanupError) => {
        console.error("Signing filing evidence cleanup failed:", cleanupError);
      });
    }

    throw error;
  }
}

