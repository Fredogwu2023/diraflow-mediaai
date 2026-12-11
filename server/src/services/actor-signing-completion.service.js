import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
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
import {
  generateSigningEvidenceCertificateFile,
  mergeSigningPackagePdfs,
} from "./signing-package-assembly.service.js";
import { assertActorContractSigningAuthorityInTransaction } from "./actor-contract-signing-authority.service.js";
import { finaliseSigningDocument } from "./signing-completion.service.js";

const SIGNING_INTENT =
  "I confirm that I have read and agree to sign this document electronically.";

function serviceError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function boundedEvidenceText(value, maxLength) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLength) : null;
}

async function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);

    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

async function runSerializableTransaction(prismaClient, callback) {
  let lastError;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await prismaClient.$transaction(callback, {
        isolationLevel: "Serializable",
      });
    } catch (error) {
      lastError = error;
      if (error?.code !== "P2034" || attempt === 2) throw error;
    }
  }

  throw lastError;
}

function getSigningDocuments(envelope) {
  return Array.isArray(envelope.documents) && envelope.documents.length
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
}

function createPackageSnapshot(envelope) {
  const documents = getSigningDocuments(envelope);

  if (documents.length < 1 || documents.length > 10) {
    throw serviceError("The signing package has an invalid document count.", 409);
  }

  const snapshot = documents.map((document, index) => {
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
    const manifest = snapshot.map((document) => ({
      sortOrder: document.sortOrder,
      filename: document.filename,
      mimeType: document.mimeType,
      sizeBytes: document.sizeBytes,
      sha256: document.sha256,
      title: document.title,
      description: document.description,
    }));

    const calculated = createHash("sha256")
      .update(JSON.stringify(manifest))
      .digest("hex");

    if (calculated !== envelope.packageSha256) {
      throw serviceError("The signing package manifest checksum does not match.", 409);
    }
  }

  const totalSize = snapshot.reduce(
    (total, document) => total + document.sizeBytes,
    0
  );

  if (
    totalSize > 500 * 1024 * 1024 ||
    envelope.documentStorageKey !== snapshot[0].storageKey ||
    envelope.documentSha256?.toLowerCase() !== snapshot[0].sha256
  ) {
    throw serviceError("The signing package metadata is invalid.", 409);
  }

  return snapshot;
}

function assertActorSigningState({
  participant,
  envelope,
  challenge,
  organizationId,
  workspaceId,
  envelopeId,
  participantId,
  userId,
  challengeId,
  now,
}) {
  if (
    !participant ||
    participant.id !== participantId ||
    participant.envelopeId !== envelopeId ||
    participant.userId !== userId
  ) {
    throw serviceError("This signing task does not belong to the authenticated user.", 403);
  }

  if (
    !envelope ||
    envelope.id !== envelopeId ||
    envelope.organizationId !== organizationId ||
    envelope.workspaceId !== workspaceId ||
    !envelope.actorId ||
    !envelope.actor ||
    envelope.actor.isActive !== true ||
    envelope.actor.organizationId !== organizationId ||
    envelope.actor.workspaceId !== workspaceId
  ) {
    throw serviceError("The Actor signing agreement is invalid or unavailable.", 404);
  }

  if (envelope.status !== "AWAITING_SIGNATURES") {
    throw serviceError("This agreement is not awaiting signatures.", 409);
  }

  if (
    participant.status !== "IDENTITY_VERIFIED" ||
    participant.signedAt ||
    participant.rejectedAt
  ) {
    throw serviceError("The participant must complete identity verification before signing.", 409);
  }

  if (
    !challenge ||
    challenge.id !== challengeId ||
    challenge.organizationId !== organizationId ||
    challenge.envelopeId !== envelopeId ||
    challenge.participantId !== participantId ||
    challenge.userId !== userId ||
    challenge.status !== "VERIFIED" ||
    !challenge.verifiedAt ||
    challenge.consumedAt ||
    challenge.expiresAt <= now
  ) {
    throw serviceError("A valid, unused Actor identity verification is required.", 409);
  }

  const firstOutstanding = envelope.participants.find(
    (item) => !["SIGNED", "CLOSED"].includes(item.status)
  );

  if (!firstOutstanding || firstOutstanding.id !== participantId) {
    throw serviceError("This signatory is not currently next in the signing order.", 409);
  }
}

function assertPackageUnchanged(currentEnvelope, snapshotEnvelope, packageSnapshot) {
  const currentDocuments = getSigningDocuments(currentEnvelope);

  const unchanged =
    currentDocuments.length === packageSnapshot.length &&
    currentDocuments.every((document, index) => {
      const original = packageSnapshot[index];

      return (
        (document.id ?? null) === original.id &&
        (document.filename ?? null) === original.filename &&
        document.storageKey === original.storageKey &&
        document.sha256?.toLowerCase() === original.sha256 &&
        Number(document.sizeBytes) === original.sizeBytes &&
        document.mimeType === original.mimeType &&
        document.sortOrder === original.sortOrder &&
        (document.title ?? null) === original.title &&
        (document.description ?? null) === original.description
      );
    });

  if (
    currentEnvelope.documentSha256 !== snapshotEnvelope.documentSha256 ||
    currentEnvelope.documentStorageKey !== snapshotEnvelope.documentStorageKey ||
    currentEnvelope.packageSha256 !== snapshotEnvelope.packageSha256 ||
    !unchanged
  ) {
    throw serviceError("The signing package changed during signing. Please restart.", 409);
  }

  return currentDocuments;
}

export async function completeActorSigning({
  organizationId,
  workspaceId,
  envelopeId,
  participantId,
  userId,
  challengeId,
  confirmSigning,
  prismaClient = prisma,
  storageDownloader = downloadStoredObjectToFile,
  storageUploader = uploadStoredBuffer,
  storageFileUploader = uploadStoredFile,
  storageVerifier = verifyStoredObject,
  storageDeleter = deleteStoredObject,
  packageCertificateGenerator = generateSigningEvidenceCertificateFile,
  packageMerger = mergeSigningPackagePdfs,
  finalDocumentGenerator = null,
  authorityChecker = assertActorContractSigningAuthorityInTransaction,
  documentFinaliser = finaliseSigningDocument,
  now = new Date(),
  ipAddress = null,
  userAgent = null,
}) {
  if (
    !organizationId ||
    !workspaceId ||
    !envelopeId ||
    !participantId ||
    !userId ||
    typeof challengeId !== "string" ||
    !/^[0-9a-f-]{36}$/i.test(challengeId) ||
    confirmSigning !== true
  ) {
    throw serviceError(
      "A valid Actor signing task, verified challenge and explicit signing confirmation are required."
    );
  }

  const participantSnapshot = await prismaClient.signingParticipant.findFirst({
    where: {
      id: participantId,
      envelopeId,
      userId,
    },
    include: {
      envelope: {
        include: {
          actor: true,
          participants: { orderBy: { signingOrder: "asc" } },
          documents: { orderBy: { sortOrder: "asc" } },
        },
      },
    },
  });

  if (!participantSnapshot) {
    throw serviceError("This signing task does not belong to the authenticated user.", 403);
  }

  const envelopeSnapshot = participantSnapshot.envelope;

  const challengeSnapshot =
    await prismaClient.actorSigningIdentityChallenge.findFirst({
      where: {
        id: challengeId,
        organizationId,
        envelopeId,
        participantId,
        userId,
      },
    });

  assertActorSigningState({
    participant: participantSnapshot,
    envelope: envelopeSnapshot,
    challenge: challengeSnapshot,
    organizationId,
    workspaceId,
    envelopeId,
    participantId,
    userId,
    challengeId,
    now,
  });

  const packageSnapshot = createPackageSnapshot(envelopeSnapshot);

  let workDirectory;

  try {
    workDirectory = await mkdtemp(
      path.join(os.tmpdir(), "diraflow-actor-signing-")
    );

    for (const document of packageSnapshot) {
      const filePath = path.join(
        workDirectory,
        `document-${document.sortOrder + 1}.pdf`
      );

      const downloaded = await storageDownloader({
        key: document.storageKey,
        filePath,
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

      if (await sha256File(filePath) !== document.sha256) {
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
      const participant = await tx.signingParticipant.findFirst({
        where: {
          id: participantId,
          envelopeId,
          userId,
        },
        include: {
          envelope: {
            include: {
              actor: true,
              participants: { orderBy: { signingOrder: "asc" } },
              documents: { orderBy: { sortOrder: "asc" } },
            },
          },
        },
      });

      if (!participant) {
        throw serviceError("The signing task is no longer available.", 409);
      }

      const envelope = participant.envelope;

      const challenge = await tx.actorSigningIdentityChallenge.findFirst({
        where: {
          id: challengeId,
          organizationId,
          envelopeId,
          participantId,
          userId,
        },
      });

      assertActorSigningState({
        participant,
        envelope,
        challenge,
        organizationId,
        workspaceId,
        envelopeId,
        participantId,
        userId,
        challengeId,
        now,
      });

      const currentDocuments = assertPackageUnchanged(
        envelope,
        envelopeSnapshot,
        packageSnapshot
      );

      // Recheck live Actor authority in this same Serializable transaction.
      const authority = await authorityChecker({
        envelopeId,
        participantId,
        signerUserId: userId,
        tx,
      });

      const challengeUpdate =
        await tx.actorSigningIdentityChallenge.updateMany({
          where: {
            id: challenge.id,
            organizationId,
            envelopeId,
            participantId,
            userId,
            status: "VERIFIED",
            consumedAt: null,
            expiresAt: { gt: now },
          },
          data: { consumedAt: now },
        });

      if (challengeUpdate.count !== 1) {
        throw serviceError("This Actor identity verification has already been used.", 409);
      }

      const participantUpdate = await tx.signingParticipant.updateMany({
        where: {
          id: participantId,
          envelopeId,
          userId,
          status: "IDENTITY_VERIFIED",
          signedAt: null,
        },
        data: {
          status: "CLOSED",
          signedAt: now,
        },
      });

      if (participantUpdate.count !== 1) {
        throw serviceError("The Actor signer task could not be closed.", 409);
      }

      const signatureEvent = await tx.signatureEvent.create({
        data: {
          envelopeId,
          participantId,
          actorIdentityChallengeId: challenge.id,
          documentSha256: envelope.documentSha256,
          packageSha256: envelope.packageSha256,
          signerName: participant.name,
          signingIntent: SIGNING_INTENT,
          verificationMethod: challenge.verificationMethod,
          signedAt: now,
          ipAddress: safeIpAddress,
          userAgent: safeUserAgent,
          evidenceMetadata: {
            challengeId: challenge.id,
            emailVerifiedAt: challenge.verifiedAt.toISOString(),
            verificationMethod: challenge.verificationMethod,
            authorityType: authority.authorityType,
            delegationId: authority.delegationId ?? null,
            originalDocumentSha256: envelope.documentSha256,
            packageSha256: envelope.packageSha256,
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
          envelopeId,
          actorId: userId,
          eventType: "ACTOR_SIGNATURE_RECORDED",
          fromStatus: "IDENTITY_VERIFIED",
          toStatus: "CLOSED",
          metadata: {
            participantId,
            signatureEventId: signatureEvent.id,
            challengeId: challenge.id,
            signingOrder: participant.signingOrder,
            authorityType: authority.authorityType,
            documentSha256: envelope.documentSha256,
          },
          ipAddress: safeIpAddress,
          userAgent: safeUserAgent,
        },
      });

      const allSignersComplete = envelope.participants.every(
        (item) =>
          item.id === participantId ||
          ["SIGNED", "CLOSED"].includes(item.status)
      );

      let envelopeStatus = envelope.status;

      if (allSignersComplete) {
        const envelopeUpdate = await tx.signingEnvelope.updateMany({
          where: {
            id: envelopeId,
            status: "AWAITING_SIGNATURES",
          },
          data: { status: "SIGNED" },
        });

        if (envelopeUpdate.count !== 1) {
          throw serviceError("The Actor agreement status could not be finalised.", 409);
        }

        envelopeStatus = "SIGNED";

        await tx.signingWorkflowEvent.create({
          data: {
            envelopeId,
            actorId: userId,
            eventType: "ALL_SIGNATURES_COMPLETED",
            fromStatus: "AWAITING_SIGNATURES",
            toStatus: "SIGNED",
            metadata: {
              participantId,
              signatureEventId: signatureEvent.id,
            },
            ipAddress: safeIpAddress,
            userAgent: safeUserAgent,
          },
        });
      }

      const nextParticipant = allSignersComplete
        ? null
        : envelope.participants.find(
            (item) =>
              item.id !== participantId &&
              !["SIGNED", "CLOSED"].includes(item.status)
          );

      return {
        signatureEventId: signatureEvent.id,
        signerTaskStatus: "CLOSED",
        envelopeStatus,
        allSignersComplete,
        nextParticipantId: nextParticipant?.id ?? null,
      };
    }
  );

  let finalDocumentStatus = "NOT_REQUIRED";
  let finalDocumentNeedsAttention = false;

  if (result.allSignersComplete) {
    const finalDocumentResult = await documentFinaliser({
      envelopeId,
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

  return {
    success: true,
    ...result,
    finalDocumentStatus,
    finalDocumentNeedsAttention,
    signingIntent: SIGNING_INTENT,
    verificationMethod: "EMAIL_OTP",
    identityVerificationNotice:
      "Email verification confirms control of the registered email address; it is not government identity verification.",
  };
}