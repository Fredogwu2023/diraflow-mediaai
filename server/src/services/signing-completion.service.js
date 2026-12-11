import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { prisma } from "../lib/prisma.js";
import {
  deleteStoredObject,
  downloadStoredObjectToFile,
  uploadStoredBuffer,
  uploadStoredFile,
  verifyStoredObject,
} from "./storage.service.js";
import { createSigningInvitation } from "./signing-invitation.service.js";
import { generateSigningEvidencePdf } from "./signing-final-document.service.js";
import {
  generateSigningEvidenceCertificateFile,
  mergeSigningPackagePdfs,
} from "./signing-package-assembly.service.js";

const SIGNING_INTENT =
  "I confirm that I have read and agree to sign this document electronically.";

function serviceError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function invitationTokenHash(token) {
  return createHash("sha256").update(token).digest("hex");
}

async function sha256File(filePath) {
  const hash = createHash("sha256");

  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }

  return hash.digest("hex");
}

function boundedEvidenceText(value, maximumLength) {
  if (typeof value !== "string") return null;
  return value.replace(/[\r\n\t]/g, " ").trim().slice(0, maximumLength) || null;
}

async function runSerializableTransaction(prismaClient, callback) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await prismaClient.$transaction(callback, {
        isolationLevel: "Serializable",
      });
    } catch (error) {
      if (error?.code !== "P2034" || attempt >= 3) {
        throw error;
      }

      await new Promise((resolve) =>
        setTimeout(resolve, 20 * (attempt + 1))
      );
    }
  }
}

function validateSigningState(invitation, challenge, now) {
  if (
    !invitation ||
    invitation.usedAt ||
    invitation.revokedAt ||
    invitation.expiresAt <= now
  ) {
    throw serviceError("This signing invitation is invalid or has expired.", 401);
  }

  const participant = invitation.participant;
  const envelope = participant?.envelope;

  if (!participant || !envelope) {
    throw serviceError("The signing invitation could not be validated.", 401);
  }

  if (envelope.actorId) {
    throw serviceError(
      "Actor-linked agreements require the Actor-specific signing authority workflow.",
      409
    );
  }

  if (envelope.status !== "AWAITING_SIGNATURES") {
    throw serviceError("This agreement is not accepting signatures.", 409);
  }

  if (participant.status !== "IDENTITY_VERIFIED") {
    throw serviceError("Complete email verification before signing.", 409);
  }

  if (
    !challenge ||
    challenge.participantId !== participant.id ||
    challenge.status !== "VERIFIED" ||
    !challenge.verifiedAt ||
    challenge.consumedAt ||
    challenge.expiresAt <= now ||
    challenge.createdAt < invitation.createdAt
  ) {
    throw serviceError(
      "The verified identity challenge is invalid, expired, or already used.",
      409
    );
  }

  const earlierParticipants = envelope.participants.filter(
    (item) => item.signingOrder < participant.signingOrder
  );

  if (
    earlierParticipants.some(
      (item) => !["SIGNED", "CLOSED"].includes(item.status)
    )
  ) {
    throw serviceError("The previous signatory must complete signing first.", 409);
  }

  const firstOutstanding = envelope.participants.find(
    (item) => !["SIGNED", "CLOSED"].includes(item.status)
  );

  if (!firstOutstanding || firstOutstanding.id !== participant.id) {
    throw serviceError("This signatory is not currently next in the signing order.", 409);
  }

  return { participant, envelope };
}

export async function finaliseSigningDocument({
  envelopeId,
  prismaClient,
  storageDownloader,
  storageUploader,
  storageFileUploader,
  storageVerifier,
  storageDeleter,
  finalDocumentGenerator,
  packageCertificateGenerator,
  packageMerger,
  now,
}) {
  let uploadedKey = null;

  const attention = {
    status: "ATTENTION_REQUIRED",
    needsAttention: true,
  };

  async function verifyFinalObject(key, checksum, size = null) {
    if (
      typeof key !== "string" ||
      !key ||
      !/^[a-f0-9]{64}$/i.test(checksum || "")
    ) {
      return false;
    }

    if (size !== null) {
      if (!Number.isSafeInteger(Number(size)) || Number(size) <= 0) {
        return false;
      }

      const verification = await storageVerifier({
        key,
        expectedSize: Number(size),
        expectedContentType: "application/pdf",
        expectedChecksum: checksum,
      });

      return verification !== false && verification?.verified !== false;
    }

    const workDirectory = await mkdtemp(
      path.join(os.tmpdir(), "diraflow-final-verify-")
    );

    try {
      const filePath = path.join(workDirectory, "final-agreement.pdf");
      const downloaded = await storageDownloader({ key, filePath });

      if (
        downloaded?.contentType !== "application/pdf" ||
        !Number.isSafeInteger(Number(downloaded.sizeBytes)) ||
        Number(downloaded.sizeBytes) <= 0
      ) {
        return false;
      }

      const buffer = await readFile(filePath);

      if (buffer.length !== Number(downloaded.sizeBytes)) {
        return false;
      }

      const actualHash = createHash("sha256").update(buffer).digest("hex");
      return actualHash === checksum.toLowerCase();
    } finally {
      await rm(workDirectory, { recursive: true, force: true });
    }
  }

  async function recordFailure(reason) {
    try {
      await prismaClient.signingWorkflowEvent.create({
        data: {
          envelopeId,
          eventType: "FINAL_DOCUMENT_FAILED",
          fromStatus: "SIGNED",
          toStatus: "ATTENTION_REQUIRED",
          metadata: {
            reason: boundedEvidenceText(reason, 300) ||
              "Final document generation or verification failed.",
          },
        },
      });
    } catch {
      // A completed signature remains successful if this audit write fails.
    }
  }

  try {
    const envelope = await prismaClient.signingEnvelope.findUnique({
      where: { id: envelopeId },
      include: {
        documents: {
          orderBy: { sortOrder: "asc" },
        },
      },
    });

    if (!envelope || envelope.status !== "SIGNED") {
      throw new Error("The signed agreement could not be reloaded.");
    }

    if (envelope.finalStorageKey) {
      const valid = await verifyFinalObject(
        envelope.finalStorageKey,
        envelope.finalSha256,
      );

      if (!valid) {
        throw new Error("The previously generated final document failed verification.");
      }

      return { status: "READY", needsAttention: false };
    }

    const documents = Array.isArray(envelope.documents) &&
      envelope.documents.length
      ? [...envelope.documents].sort((a, b) => a.sortOrder - b.sortOrder)
      : [{
          id: null,
          filename: envelope.documentFilename,
          mimeType: envelope.documentMimeType,
          sizeBytes: envelope.documentSizeBytes,
          storageKey: envelope.documentStorageKey,
          sha256: envelope.documentSha256,
          sortOrder: 0,
        }];

    if (
      documents.length < 1 ||
      documents.length > 10 ||
      !documents[0].storageKey ||
      documents[0].storageKey !== envelope.documentStorageKey ||
      documents[0].sha256 !== envelope.documentSha256
    ) {
      throw new Error("The signing package document manifest is invalid.");
    }

    let aggregateBytes = 0;

    for (let index = 0; index < documents.length; index += 1) {
      const document = documents[index];
      const size = Number(document.sizeBytes);

      if (
        document.sortOrder !== index ||
        !document.storageKey ||
        document.mimeType !== "application/pdf" ||
        !/^[a-f0-9]{64}$/i.test(document.sha256 || "") ||
        !Number.isSafeInteger(size) ||
        size <= 0 ||
        size > 100 * 1024 * 1024
      ) {
        throw new Error(`Signing package document ${index + 1} has invalid metadata.`);
      }

      aggregateBytes += size;
    }

    if (aggregateBytes > 500 * 1024 * 1024) {
      throw new Error("The signing package exceeds the 500MB aggregate limit.");
    }

    if (envelope.packageSha256) {
      const packageManifest = documents.map((document) => ({
        sortOrder: document.sortOrder,
        filename: document.filename,
        mimeType: document.mimeType,
        sizeBytes: Number(document.sizeBytes),
        sha256: document.sha256,
        title: document.title ?? null,
        description: document.description ?? null,
      }));

      const calculatedPackageSha256 = createHash("sha256")
        .update(JSON.stringify(packageManifest))
        .digest("hex");

      if (calculatedPackageSha256 !== envelope.packageSha256) {
        throw new Error("The signing package manifest checksum does not match.");
      }
    }

    const signatureEvents = await prismaClient.signatureEvent.findMany({
      where: { envelopeId },
      orderBy: { signedAt: "asc" },
    });

    if (!signatureEvents.length) {
      throw new Error("No persisted signature evidence was found.");
    }

    const workDirectory = await mkdtemp(
      path.join(os.tmpdir(), "diraflow-final-package-")
    );

    let finalSha256;
    let finalSizeBytes;
    let finalBuffer = null;
    let finalPath = null;

    try {
      const originalPaths = [];

      for (const document of documents) {
        const originalPath = path.join(
          workDirectory,
          `${String(document.sortOrder + 1).padStart(2, "0")}-original.pdf`
        );

        const downloaded = await storageDownloader({
          key: document.storageKey,
          filePath: originalPath,
        });

        if (
          Number(downloaded?.sizeBytes) !== Number(document.sizeBytes) ||
          downloaded?.contentType !== "application/pdf"
        ) {
          throw new Error(
            `Original document ${document.sortOrder + 1} metadata changed.`
          );
        }

        const originalHash = await sha256File(originalPath);

        if (originalHash !== document.sha256.toLowerCase()) {
          throw new Error(
            `Original document ${document.sortOrder + 1} checksum changed.`
          );
        }

        originalPaths.push(originalPath);
      }

      if (typeof finalDocumentGenerator === "function") {
        // Compatibility path for existing tests and explicitly injected
        // legacy generators. Production uses the file-based package path.
        const originalPdfBuffer = await readFile(originalPaths[0]);

        finalBuffer = await finalDocumentGenerator({
          originalPdfBuffer,
          envelope,
          signatureEvents,
        });

        if (!Buffer.isBuffer(finalBuffer) || finalBuffer.length === 0) {
          throw new Error("The final document generator returned no PDF.");
        }

        finalSha256 = createHash("sha256")
          .update(finalBuffer)
          .digest("hex");

        finalSizeBytes = finalBuffer.length;
      } else {
        const certificatePath = path.join(
          workDirectory,
          "signature-evidence-certificate.pdf"
        );

        finalPath = path.join(workDirectory, "final-signing-package.pdf");

        await packageCertificateGenerator({
          outputPath: certificatePath,
          envelope,
          documents: documents.map((document) => ({
            filename: document.filename,
            sha256: document.sha256,
            sortOrder: document.sortOrder,
          })),
          signatureEvents,
          now,
        });

        await packageMerger({
          documentPaths: originalPaths,
          certificatePath,
          outputPath: finalPath,
        });

        const { stat } = await import("node:fs/promises");
        const finalInfo = await stat(finalPath);

        if (!finalInfo.isFile() || finalInfo.size <= 0) {
          throw new Error("The package merger produced no final PDF.");
        }

        finalSizeBytes = finalInfo.size;
        finalSha256 = await sha256File(finalPath);
      }

      const key =
        `org/${envelope.organizationId}/signing/final/` +
        `${envelope.id}/${randomUUID()}.pdf`;

      uploadedKey = key;

      if (finalPath) {
        await storageFileUploader({
          key,
          filePath: finalPath,
          contentType: "application/pdf",
          metadata: { sha256: finalSha256 },
        });
      } else {
        await storageUploader({
          key,
          buffer: finalBuffer,
          contentType: "application/pdf",
          metadata: { sha256: finalSha256 },
        });
      }

      const uploadedValid = await verifyFinalObject(
        key,
        finalSha256,
        finalSizeBytes
      );

      if (!uploadedValid) {
        throw new Error("The uploaded final document failed verification.");
      }

      const persisted = await runSerializableTransaction(
        prismaClient,
        async (tx) => {
          const update = await tx.signingEnvelope.updateMany({
            where: {
              id: envelopeId,
              status: "SIGNED",
              finalStorageKey: null,
            },
            data: {
              finalStorageKey: key,
              finalSha256,
              finalisedAt: now,
            },
          });

          if (update.count !== 1) return false;

          await tx.signingWorkflowEvent.create({
            data: {
              envelopeId,
              eventType: "FINAL_DOCUMENT_GENERATED",
              fromStatus: "SIGNED",
              toStatus: "SIGNED",
              metadata: {
                finalSha256,
                finalSizeBytes,
                packageDocumentCount: documents.length,
                packageSha256: envelope.packageSha256 ?? null,
                signatureEventCount: signatureEvents.length,
              },
            },
          });

          return true;
        }
      );

      if (persisted) {
        uploadedKey = null;
        return { status: "READY", needsAttention: false };
      }

      const winner = await prismaClient.signingEnvelope.findUnique({
        where: { id: envelopeId },
      });

      if (
        winner?.finalStorageKey &&
        await verifyFinalObject(
          winner.finalStorageKey,
          winner.finalSha256
        )
      ) {
        if (uploadedKey) {
          try {
            await storageDeleter({ key: uploadedKey });
          } catch {
            // Reconciliation can clean up an unreferenced losing object.
          }
          uploadedKey = null;
        }

        return { status: "READY", needsAttention: false };
      }

      throw new Error("The final document could not be persisted.");
    } finally {
      await rm(workDirectory, { recursive: true, force: true });
    }
  } catch (error) {
    if (uploadedKey) {
      try {
        await storageDeleter({ key: uploadedKey });
      } catch {
        // Leave cleanup for storage reconciliation.
      }
    }

    await recordFailure(error?.message);
    return attention;
  }
}
export async function completePublicSigning({
  invitationToken,
  challengeId,
  confirmSigning,
  prismaClient = prisma,
  storageDownloader = downloadStoredObjectToFile,
  storageUploader = uploadStoredBuffer,
  storageFileUploader = uploadStoredFile,
  packageCertificateGenerator = generateSigningEvidenceCertificateFile,
  packageMerger = mergeSigningPackagePdfs,
  storageVerifier = verifyStoredObject,
  storageDeleter = deleteStoredObject,
  finalDocumentGenerator = null,
  createInvitation = createSigningInvitation,
  now = new Date(),
  ipAddress = null,
  userAgent = null,
}) {
  if (
    typeof invitationToken !== "string" ||
    invitationToken.length < 32 ||
    invitationToken.length > 256 ||
    typeof challengeId !== "string" ||
    !/^[0-9a-f-]{36}$/i.test(challengeId) ||
    confirmSigning !== true
  ) {
    throw serviceError(
      "A valid invitation, verified challenge and explicit signing confirmation are required."
    );
  }

  const tokenHash = invitationTokenHash(invitationToken);

  const invitationSnapshot = await prismaClient.signingInvitation.findUnique({
    where: { tokenHash },
    include: {
      participant: {
        include: {
          envelope: {
            include: {
              participants: {
                orderBy: { signingOrder: "asc" },
              },
              documents: {
                orderBy: { sortOrder: "asc" },
              },
            },
          },
        },
      },
    },
  });

  if (!invitationSnapshot) {
    throw serviceError("This signing invitation is invalid or has expired.", 401);
  }

  const challengeSnapshot = await prismaClient.identityChallenge.findFirst({
    where: {
      id: challengeId,
      participantId: invitationSnapshot.participantId,
    },
  });

  const { envelope } = validateSigningState(
    invitationSnapshot,
    challengeSnapshot,
    now
  );

  const signingDocuments =
    Array.isArray(envelope.documents) && envelope.documents.length
      ? envelope.documents
      : [{
          id: null,
          filename: envelope.documentFilename,
          mimeType: envelope.documentMimeType,
          sizeBytes: envelope.documentSizeBytes,
          storageKey: envelope.documentStorageKey,
          sha256: envelope.documentSha256,
          sortOrder: 0,
          title: null,
          description: null,
        }];

  if (signingDocuments.length < 1 || signingDocuments.length > 10) {
    throw serviceError("The signing package has an invalid document count.", 409);
  }

  const packageSnapshot = signingDocuments.map((document, index) => {
    const sizeBytes = Number(document.sizeBytes);

    if (
      !document.storageKey ||
      document.mimeType !== "application/pdf" ||
      !/^[a-f0-9]{64}$/i.test(document.sha256 || "") ||
      !Number.isSafeInteger(sizeBytes) ||
      sizeBytes <= 0 ||
      document.sortOrder !== index
    ) {
      throw serviceError("A signing package document has invalid metadata.", 409);
    }

    return {
      id: document.id ?? null,
      filename: document.filename ?? null,
      storageKey: document.storageKey,
      sha256: document.sha256.toLowerCase(),
      sizeBytes,
      mimeType: document.mimeType,
      sortOrder: document.sortOrder,
      title: document.title ?? null,
      description: document.description ?? null,
    };
  });

  if (envelope.packageSha256) {
    const packageManifest = packageSnapshot.map((document) => ({
      sortOrder: document.sortOrder,
      filename: document.filename,
      mimeType: document.mimeType,
      sizeBytes: document.sizeBytes,
      sha256: document.sha256,
      title: document.title,
      description: document.description,
    }));

    const calculatedPackageSha256 = createHash("sha256")
      .update(JSON.stringify(packageManifest))
      .digest("hex");

    if (calculatedPackageSha256 !== envelope.packageSha256) {
      throw serviceError("The signing package manifest checksum does not match.", 409);
    }
  }

  const packageSizeBytes = packageSnapshot.reduce(
    (total, document) => total + document.sizeBytes,
    0
  );

  if (
    packageSizeBytes > 500 * 1024 * 1024 ||
    envelope.documentStorageKey !== packageSnapshot[0].storageKey ||
    envelope.documentSha256.toLowerCase() !== packageSnapshot[0].sha256
  ) {
    throw serviceError("The signing package metadata is invalid.", 409);
  }

  let workDirectory;

  try {
    workDirectory = await mkdtemp(
      path.join(os.tmpdir(), "diraflow-signing-")
    );

    for (const document of packageSnapshot) {
      const documentPath = path.join(
        workDirectory,
        `document-${document.sortOrder + 1}.pdf`
      );

      const downloaded = await storageDownloader({
        key: document.storageKey,
        filePath: documentPath,
      });

      if (
        Number(downloaded.sizeBytes) !== document.sizeBytes ||
        downloaded.contentType !== document.mimeType
      ) {
        throw serviceError(
          "A stored package document does not match its recorded metadata.",
          409
        );
      }

      const actualSha256 = await sha256File(documentPath);

      if (actualSha256 !== document.sha256) {
        throw serviceError(
          "A package document checksum does not match. Signing has been stopped.",
          409
        );
      }
    }
  } finally {
    if (workDirectory) {
      await rm(workDirectory, { recursive: true, force: true });
    }
  }

  const safeIpAddress = boundedEvidenceText(ipAddress, 64);
  const safeUserAgent = boundedEvidenceText(userAgent, 512);

  const result = await runSerializableTransaction(
    prismaClient,
    async (tx) => {
      const invitation = await tx.signingInvitation.findUnique({
        where: { tokenHash },
        include: {
          participant: {
            include: {
              envelope: {
                include: {
                  participants: {
                    orderBy: { signingOrder: "asc" },
                  },
                  documents: {
                    orderBy: { sortOrder: "asc" },
                  },
                },
              },
            },
          },
        },
      });

      if (!invitation) {
        throw serviceError("This signing invitation is invalid or has expired.", 401);
      }

      const challenge = await tx.identityChallenge.findFirst({
        where: {
          id: challengeId,
          participantId: invitation.participantId,
        },
      });

      const { participant, envelope: currentEnvelope } =
        validateSigningState(invitation, challenge, now);

      const currentDocuments =
        Array.isArray(currentEnvelope.documents) && currentEnvelope.documents.length
          ? currentEnvelope.documents
          : [{
              id: null,
              filename: currentEnvelope.documentFilename,
              storageKey: currentEnvelope.documentStorageKey,
              sha256: currentEnvelope.documentSha256,
              sizeBytes: currentEnvelope.documentSizeBytes,
              mimeType: currentEnvelope.documentMimeType,
              sortOrder: 0,
            }];

      const packageUnchanged =
        currentDocuments.length === packageSnapshot.length &&
        currentDocuments.every((document, index) => {
          const snapshot = packageSnapshot[index];

          return (
            document.id === snapshot.id &&
            document.filename === snapshot.filename &&
            document.storageKey === snapshot.storageKey &&
            document.sha256.toLowerCase() === snapshot.sha256 &&
            Number(document.sizeBytes) === snapshot.sizeBytes &&
            document.mimeType === snapshot.mimeType &&
            document.sortOrder === snapshot.sortOrder &&
            (document.title ?? null) === snapshot.title &&
            (document.description ?? null) === snapshot.description
          );
        });

      if (
        currentEnvelope.documentSha256 !== envelope.documentSha256 ||
        currentEnvelope.documentStorageKey !== envelope.documentStorageKey ||
        currentEnvelope.packageSha256 !== envelope.packageSha256 ||
        !packageUnchanged
      ) {
        throw serviceError("The signing package changed during signing. Please restart.", 409);
      }

      const challengeUpdate = await tx.identityChallenge.updateMany({
        where: {
          id: challenge.id,
          participantId: participant.id,
          status: "VERIFIED",
          consumedAt: null,
          expiresAt: { gt: now },
        },
        data: { consumedAt: now },
      });

      if (challengeUpdate.count !== 1) {
        throw serviceError("This verification challenge has already been used.", 409);
      }

      const invitationUpdate = await tx.signingInvitation.updateMany({
        where: {
          id: invitation.id,
          participantId: participant.id,
          usedAt: null,
          revokedAt: null,
          expiresAt: { gt: now },
        },
        data: { usedAt: now },
      });

      if (invitationUpdate.count !== 1) {
        throw serviceError("This signing invitation has already been used.", 409);
      }

      const participantUpdate = await tx.signingParticipant.updateMany({
        where: {
          id: participant.id,
          status: "IDENTITY_VERIFIED",
          signedAt: null,
        },
        data: {
          status: "CLOSED",
          signedAt: now,
        },
      });

      if (participantUpdate.count !== 1) {
        throw serviceError("The signer task could not be closed.", 409);
      }

      const signatureEvent = await tx.signatureEvent.create({
        data: {
          envelopeId: currentEnvelope.id,
          participantId: participant.id,
          identityChallengeId: challenge.id,
          documentSha256: currentEnvelope.documentSha256,
          packageSha256: currentEnvelope.packageSha256,
          signerName: participant.name,
          signingIntent: SIGNING_INTENT,
          verificationMethod: challenge.verificationMethod,
          signedAt: now,
          ipAddress: safeIpAddress,
          userAgent: safeUserAgent,
          evidenceMetadata: {
            invitationId: invitation.id,
            challengeId: challenge.id,
            emailVerifiedAt: challenge.verifiedAt.toISOString(),
            verificationMethod: challenge.verificationMethod,
            originalDocumentSha256: currentEnvelope.documentSha256,
            packageSha256: currentEnvelope.packageSha256,
            documents: packageSnapshot.map((document) => ({
              filename: document.filename,
              sortOrder: document.sortOrder,
              sha256: document.sha256,
            })),
          },
        },
      });

      const persistedDocuments = currentDocuments.filter(
        (document) => document.id
      );

      if (persistedDocuments.length) {
        await tx.signingDocumentSignature.createMany({
          data: persistedDocuments.map((document) => ({
            signatureEventId: signatureEvent.id,
            signingDocumentId: document.id,
            documentSha256: document.sha256,
            createdAt: now,
          })),
        });
      }

      await tx.signingWorkflowEvent.create({
        data: {
          envelopeId: currentEnvelope.id,
          eventType: "SIGNATURE_RECORDED",
          fromStatus: "IDENTITY_VERIFIED",
          toStatus: "CLOSED",
          metadata: {
            participantId: participant.id,
            signatureEventId: signatureEvent.id,
            signingOrder: participant.signingOrder,
            documentSha256: currentEnvelope.documentSha256,
          },
          ipAddress: safeIpAddress,
          userAgent: safeUserAgent,
        },
      });

      const allSignersComplete = currentEnvelope.participants.every(
        (item) =>
          item.id === participant.id ||
          ["SIGNED", "CLOSED"].includes(item.status)
      );

      let envelopeStatus = currentEnvelope.status;

      if (allSignersComplete) {
        const envelopeUpdate = await tx.signingEnvelope.updateMany({
          where: {
            id: currentEnvelope.id,
            status: "AWAITING_SIGNATURES",
          },
          data: { status: "SIGNED" },
        });

        if (envelopeUpdate.count !== 1) {
          throw serviceError("The agreement status could not be finalised.", 409);
        }

        envelopeStatus = "SIGNED";

        await tx.signingWorkflowEvent.create({
          data: {
            envelopeId: currentEnvelope.id,
            eventType: "ALL_SIGNATURES_COMPLETED",
            fromStatus: "AWAITING_SIGNATURES",
            toStatus: "SIGNED",
            metadata: {
              signatureEventId: signatureEvent.id,
              finalSignerParticipantId: participant.id,
            },
            ipAddress: safeIpAddress,
            userAgent: safeUserAgent,
          },
        });
      }

      const nextParticipant = currentEnvelope.participants.find(
        (item) =>
          item.id !== participant.id &&
          !["SIGNED", "CLOSED"].includes(item.status)
      );

      const nextSignerPending =
        !allSignersComplete && Boolean(nextParticipant);

      return {
        signatureEventId: signatureEvent.id,
        signerTaskStatus: "CLOSED",
        envelopeStatus,
        allSignersComplete,
        nextSignerPending,
        nextInvitationContext: nextSignerPending
          ? {
              organizationId: currentEnvelope.organizationId,
              envelopeId: currentEnvelope.id,
              invitedById: currentEnvelope.senderId,
            }
          : null,
      };
    }
  );

  const {
    nextInvitationContext,
    ...safeResult
  } = result;

  let finalDocumentStatus = "NOT_REQUIRED";
  let finalDocumentNeedsAttention = false;

  if (safeResult.allSignersComplete) {
    const finalDocumentResult = await finaliseSigningDocument({
      envelopeId: invitationSnapshot.participant.envelope.id,
      prismaClient,
      storageDownloader,
      storageUploader,
      storageFileUploader,
      packageCertificateGenerator,
      packageMerger,
      storageVerifier,
      storageDeleter,
      finalDocumentGenerator,
      now,
    });

    finalDocumentStatus = finalDocumentResult.status;
    finalDocumentNeedsAttention = finalDocumentResult.needsAttention;
  }

  let nextInvitationStatus = "NOT_REQUIRED";
  let nextInvitationNeedsAttention = false;

  if (nextInvitationContext) {
    try {
      const invitationResult = await createInvitation({
        ...nextInvitationContext,
        prismaClient,
        now,
      });

      if (invitationResult?.deliveryStatus === "SENT") {
        nextInvitationStatus = "SENT";
      } else {
        nextInvitationStatus = "ATTENTION_REQUIRED";
        nextInvitationNeedsAttention = true;
      }
    } catch {
      nextInvitationStatus = "ATTENTION_REQUIRED";
      nextInvitationNeedsAttention = true;
    }
  }

  return {
    success: true,
    ...safeResult,
    nextInvitationStatus,
    nextInvitationNeedsAttention,
    finalDocumentStatus,
    finalDocumentNeedsAttention,
    signingIntent: SIGNING_INTENT,
    verificationMethod: "EMAIL_OTP",
    identityVerificationNotice:
      "Email verification confirms control of the invited email address; it is not government identity verification.",
  };
}

