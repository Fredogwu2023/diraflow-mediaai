import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

import { completePublicSigning } from "./signing-completion.service.js";

const NOW = new Date("2026-12-03T18:45:00.000Z");
const TOKEN = "test-invitation-token-0123456789-abcdef";
const CHALLENGE_ID = "123e4567-e89b-42d3-a456-426614174000";
const PDF = Buffer.from("%PDF-1.7\nDiraFlow signing test document\n%%EOF\n");

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function packageManifestSha256(documents) {
  const manifest = documents.map((document) => ({
    sortOrder: document.sortOrder,
    filename: document.filename,
    mimeType: document.mimeType,
    sizeBytes: Number(document.sizeBytes),
    sha256: document.sha256,
    title: document.title ?? null,
    description: document.description ?? null,
  }));

  return sha256(Buffer.from(JSON.stringify(manifest)));
}

function createHarness(options = {}) {
  const participant = {
    id: "participant-1",
    name: "Test Signer",
    email: "signer@example.test",
    signingOrder: 1,
    status: "IDENTITY_VERIFIED",
    signedAt: null,
  };

  const nextParticipant = {
    id: "participant-2",
    name: "Next Signer",
    email: "next@example.test",
    signingOrder: 2,
    status: "PENDING",
    signedAt: null,
  };

  const participants = options.multipleSigners
    ? [participant, nextParticipant]
    : [participant];

  const envelope = {
    id: "envelope-1",
    organizationId: "org-1",
    senderId: "sender-1",
    reference: "AGR-TEST-001",
    title: "Test Agreement",
    documentFilename: "test-agreement.pdf",
    finalStorageKey: null,
    finalSha256: null,
    finalisedAt: null,
    actorId: options.actorId ?? null,
    status: "AWAITING_SIGNATURES",
    documentStorageKey: "org/org-1/signing/envelopes/test-document",
    documentSha256: options.documentSha256 ?? sha256(PDF),
    documentMimeType: "application/pdf",
    documentSizeBytes: BigInt(PDF.length),
    packageSha256: options.packageSha256 ?? null,
    documents: options.documents ?? [],
    participants,
  };

  const invitation = {
    id: "invitation-1",
    tokenHash: sha256(Buffer.from(TOKEN)),
    participantId: participant.id,
    createdAt: new Date(NOW.getTime() - 60_000),
    expiresAt: options.invitationExpired
      ? new Date(NOW.getTime() - 1)
      : new Date(NOW.getTime() + 60 * 60_000),
    usedAt: options.invitationUsed ? NOW : null,
    revokedAt: null,
    participant: {
      ...participant,
      envelope,
    },
  };

  const challenge = {
    id: CHALLENGE_ID,
    participantId: participant.id,
    status: "VERIFIED",
    verifiedAt: new Date(NOW.getTime() - 30_000),
    consumedAt: null,
    expiresAt: new Date(NOW.getTime() + 10 * 60_000),
    createdAt: new Date(NOW.getTime() - 30_000),
    verificationMethod: "EMAIL_OTP",
  };

  const state = {
    participant,
    nextParticipant,
    envelope,
    invitation,
    challenge,
    signatureEvents: [],
    documentSignatures: [],
    downloadedKeys: [],
    workflowEvents: [],
    uploadedObjects: [],
    deletedKeys: [],
    verifyCalls: [],
    generatorCalls: [],
    transactionCalls: 0,
    invitationHandoffCalls: [],
  };

  const tx = {
    signingInvitation: {
      findUnique: async ({ where }) =>
        where.tokenHash === invitation.tokenHash ? invitation : null,

      updateMany: async ({ where, data }) => {
        const matches =
          where.id === invitation.id &&
          where.participantId === participant.id &&
          invitation.usedAt === where.usedAt &&
          invitation.revokedAt === where.revokedAt &&
          invitation.expiresAt > where.expiresAt.gt;

        if (!matches) return { count: 0 };

        Object.assign(invitation, data);
        return { count: 1 };
      },
    },

    identityChallenge: {
      findFirst: async ({ where }) =>
        where.id === challenge.id &&
        where.participantId === challenge.participantId
          ? challenge
          : null,

      updateMany: async ({ where, data }) => {
        const matches =
          where.id === challenge.id &&
          where.participantId === participant.id &&
          challenge.status === where.status &&
          challenge.consumedAt === where.consumedAt &&
          challenge.expiresAt > where.expiresAt.gt;

        if (!matches) return { count: 0 };

        Object.assign(challenge, data);
        return { count: 1 };
      },
    },

    signingParticipant: {
      updateMany: async ({ where, data }) => {
        const matches =
          where.id === participant.id &&
          participant.status === where.status &&
          participant.signedAt === where.signedAt;

        if (!matches) return { count: 0 };

        Object.assign(participant, data);
        return { count: 1 };
      },
    },

    signatureEvent: {
      create: async ({ data }) => {
        const event = { id: "signature-event-1", ...data };
        state.signatureEvents.push(event);
        return event;
      },
    },

    signingDocumentSignature: {
      createMany: async ({ data }) => {
        state.documentSignatures.push(...data);
        return { count: data.length };
      },
    },

    signingWorkflowEvent: {
      create: async ({ data }) => {
        state.workflowEvents.push(data);
        return data;
      },
    },

    signingEnvelope: {
      updateMany: async ({ where, data }) => {
        if (
          where.id !== envelope.id ||
          envelope.status !== where.status ||
          (
            Object.prototype.hasOwnProperty.call(where, "finalStorageKey") &&
            envelope.finalStorageKey !== where.finalStorageKey
          )
        ) {
          return { count: 0 };
        }

        Object.assign(envelope, data);
        return { count: 1 };
      },
    },
  };

  const prismaClient = {
    signingInvitation: tx.signingInvitation,
    identityChallenge: tx.identityChallenge,
    signingEnvelope: {
      findUnique: async ({ where }) =>
        where.id === envelope.id ? envelope : null,
    },
    signatureEvent: {
      findMany: async () => [...state.signatureEvents],
    },
    signingWorkflowEvent: tx.signingWorkflowEvent,

    $transaction: async (callback) => {
      state.transactionCalls += 1;
      return callback(tx);
    },
  };

  const storageDownloader = async ({ key, filePath }) => {
    state.downloadedKeys.push(key);

    const documentBuffer = options.documentFiles?.[key] ?? PDF;
    await writeFile(filePath, documentBuffer);

    return {
      key,
      filePath,
      sizeBytes: documentBuffer.length,
      contentType: "application/pdf",
    };
  };

  const finalPdf = Buffer.from(
    "%PDF-1.7\nDiraFlow completed agreement test\n%%EOF\n"
  );

  const storageUploader = async (input) => {
    state.uploadedObjects.push(input);
    return { key: input.key };
  };

  const storageVerifier = async (input) => {
    state.verifyCalls.push(input);
    return { verified: true };
  };

  const storageDeleter = async ({ key }) => {
    state.deletedKeys.push(key);
    return { deleted: true };
  };

  const finalDocumentGenerator = async (input) => {
    state.generatorCalls.push(input);
    return finalPdf;
  };

  return {
    state,
    prismaClient,
    storageDownloader,
    storageUploader,
    storageVerifier,
    storageDeleter,
    finalDocumentGenerator,
    finalPdf,
  };
}

function complete(harness, overrides = {}) {
  return completePublicSigning({
    invitationToken: TOKEN,
    challengeId: CHALLENGE_ID,
    confirmSigning: true,
    prismaClient: harness.prismaClient,
    storageDownloader: harness.storageDownloader,
    storageUploader: harness.storageUploader,
    storageVerifier: harness.storageVerifier,
    storageDeleter: harness.storageDeleter,
    finalDocumentGenerator: harness.finalDocumentGenerator,
    now: NOW,
    ipAddress: "127.0.0.1",
    userAgent: "DiraFlow-test",
    createInvitation: async (input) => {
      harness.state.invitationHandoffCalls.push(input);
      return { deliveryStatus: "SENT" };
    },
    ...overrides,
  });
}

test("verifies every package document and links the signer to each document", async () => {
  const firstPdf = Buffer.from("%PDF-1.7\nFirst package document\n%%EOF\n");
  const secondPdf = Buffer.from("%PDF-1.7\nSecond package document\n%%EOF\n");

  const firstKey = "org/org-1/signing/envelopes/package-document-1";
  const secondKey = "org/org-1/signing/envelopes/package-document-2";

  const documents = [
    {
      id: "signing-document-1",
      filename: "01-agreement.pdf",
      storageKey: firstKey,
      sha256: sha256(firstPdf),
      sizeBytes: BigInt(firstPdf.length),
      mimeType: "application/pdf",
      sortOrder: 0,
    },
    {
      id: "signing-document-2",
      filename: "02-schedule.pdf",
      storageKey: secondKey,
      sha256: sha256(secondPdf),
      sizeBytes: BigInt(secondPdf.length),
      mimeType: "application/pdf",
      sortOrder: 1,
    },
  ];

  const packageSha256 = packageManifestSha256(documents);

  const harness = createHarness({
    multipleSigners: true,
    documents,
    packageSha256,
    documentFiles: {
      [firstKey]: firstPdf,
      [secondKey]: secondPdf,
    },
    documentSha256: documents[0].sha256,
  });

  harness.state.envelope.documentStorageKey = firstKey;
  harness.state.envelope.documentFilename = documents[0].filename;
  harness.state.envelope.documentMimeType = "application/pdf";
  harness.state.envelope.documentSizeBytes = documents[0].sizeBytes;

  const result = await complete(harness);

  assert.equal(result.success, true);
  assert.deepEqual(
    harness.state.downloadedKeys,
    [firstKey, secondKey]
  );

  assert.equal(harness.state.signatureEvents.length, 1);

  const signatureEvent = harness.state.signatureEvents[0];

  assert.equal(signatureEvent.packageSha256, packageSha256);
  assert.equal(signatureEvent.documentSha256, documents[0].sha256);

  assert.deepEqual(
    signatureEvent.evidenceMetadata.documents,
    documents.map((document) => ({
      filename: document.filename,
      sortOrder: document.sortOrder,
      sha256: document.sha256,
    }))
  );

  assert.deepEqual(
    harness.state.documentSignatures.map((link) => ({
      signatureEventId: link.signatureEventId,
      signingDocumentId: link.signingDocumentId,
      documentSha256: link.documentSha256,
    })),
    documents.map((document) => ({
      signatureEventId: signatureEvent.id,
      signingDocumentId: document.id,
      documentSha256: document.sha256,
    }))
  );

  assert.equal(harness.state.participant.status, "CLOSED");
  assert.equal(harness.state.envelope.status, "AWAITING_SIGNATURES");
});
test("finalises a multi-document package using the file-based production path", async () => {
  const firstPdf = Buffer.from("%PDF-1.7\nFIRST ORIGINAL DOCUMENT\n%%EOF\n");
  const secondPdf = Buffer.from("%PDF-1.7\nSECOND ORIGINAL DOCUMENT\n%%EOF\n");

  const firstKey = "org/org-1/signing/envelopes/production-document-1";
  const secondKey = "org/org-1/signing/envelopes/production-document-2";

  const documents = [
    {
      id: "production-document-1",
      filename: "01-agreement.pdf",
      storageKey: firstKey,
      sha256: sha256(firstPdf),
      sizeBytes: BigInt(firstPdf.length),
      mimeType: "application/pdf",
      sortOrder: 0,
    },
    {
      id: "production-document-2",
      filename: "02-schedule.pdf",
      storageKey: secondKey,
      sha256: sha256(secondPdf),
      sizeBytes: BigInt(secondPdf.length),
      mimeType: "application/pdf",
      sortOrder: 1,
    },
  ];

  const packageSha256 = packageManifestSha256(documents);

  const harness = createHarness({
    documents,
    packageSha256,
    documentSha256: documents[0].sha256,
    documentFiles: {
      [firstKey]: firstPdf,
      [secondKey]: secondPdf,
    },
  });

  harness.state.envelope.documentStorageKey = firstKey;
  harness.state.envelope.documentFilename = documents[0].filename;
  harness.state.envelope.documentMimeType = "application/pdf";
  harness.state.envelope.documentSizeBytes = documents[0].sizeBytes;

  const certificatePdf = Buffer.from(
    "%PDF-1.7\nSIGNATURE EVIDENCE CERTIFICATE\n%%EOF\n"
  );
  const finalPdf = Buffer.from(
    "%PDF-1.7\nFIRST ORIGINAL DOCUMENT\nSECOND ORIGINAL DOCUMENT\nSIGNATURE EVIDENCE CERTIFICATE\n%%EOF\n"
  );

  const fileUploads = [];
  const certificateCalls = [];
  const mergerCalls = [];

  const result = await complete(harness, {
    finalDocumentGenerator: null,

    packageCertificateGenerator: async (input) => {
      certificateCalls.push(input);
      await writeFile(input.outputPath, certificatePdf);
      return {
        outputPath: input.outputPath,
        sizeBytes: certificatePdf.length,
        sha256: sha256(certificatePdf),
      };
    },

    packageMerger: async (input) => {
      mergerCalls.push(input);

      const originalBuffers = await Promise.all(
        input.documentPaths.map((filePath) => readFile(filePath))
      );
      const actualCertificate = await readFile(input.certificatePath);

      assert.deepEqual(originalBuffers, [firstPdf, secondPdf]);
      assert.deepEqual(actualCertificate, certificatePdf);

      await writeFile(input.outputPath, finalPdf);
      return { outputPath: input.outputPath };
    },

    storageFileUploader: async (input) => {
      const buffer = await readFile(input.filePath);
      fileUploads.push({ ...input, buffer });
      return { key: input.key, sizeBytes: buffer.length };
    },

    storageVerifier: async (input) => {
      const uploaded = fileUploads.find((item) => item.key === input.key);

      return {
        verified: Boolean(
          uploaded &&
          uploaded.buffer.length === input.expectedSize &&
          sha256(uploaded.buffer) === input.expectedChecksum &&
          input.expectedContentType === "application/pdf"
        ),
      };
    },
  });

  assert.equal(result.success, true);
  assert.equal(result.envelopeStatus, "SIGNED");
  assert.equal(result.finalDocumentStatus, "READY");
  assert.equal(result.finalDocumentNeedsAttention, false);

  assert.deepEqual(
    harness.state.downloadedKeys,
    [firstKey, secondKey, firstKey, secondKey]
  );
  assert.equal(harness.state.generatorCalls.length, 0);

  assert.equal(certificateCalls.length, 1);
  assert.deepEqual(
    certificateCalls[0].documents,
    documents.map((document) => ({
      filename: document.filename,
      sha256: document.sha256,
      sortOrder: document.sortOrder,
    }))
  );
  assert.equal(certificateCalls[0].signatureEvents.length, 1);

  assert.equal(mergerCalls.length, 1);
  assert.equal(mergerCalls[0].documentPaths.length, 2);

  assert.equal(fileUploads.length, 1);
  assert.deepEqual(fileUploads[0].buffer, finalPdf);
  assert.equal(fileUploads[0].contentType, "application/pdf");

  assert.equal(harness.state.envelope.finalSha256, sha256(finalPdf));
  assert.ok(harness.state.envelope.finalStorageKey);
  assert.equal(
    harness.state.envelope.finalisedAt.getTime(),
    NOW.getTime()
  );

  assert.equal(harness.state.documentSignatures.length, 2);
  assert.ok(
    harness.state.workflowEvents.some(
      (event) => event.eventType === "FINAL_DOCUMENT_GENERATED"
    )
  );
});
test("rejects public signing when package document metadata has changed", async () => {
  const documents = [
    {
      id: "tamper-document-1",
      filename: "original-agreement.pdf",
      storageKey: "org/org-1/signing/envelopes/test-document",
      sha256: sha256(PDF),
      sizeBytes: BigInt(PDF.length),
      mimeType: "application/pdf",
      sortOrder: 0,
    },
  ];

  const harness = createHarness({
    documents,
    packageSha256: packageManifestSha256(documents),
    documentSha256: documents[0].sha256,
  });

  harness.state.envelope.documents[0].filename = "changed-agreement.pdf";

  await assert.rejects(
    complete(harness),
    (error) => error.statusCode === 409 &&
      error.message === "The signing package manifest checksum does not match."
  );

  assert.equal(harness.state.signatureEvents.length, 0);
  assert.equal(harness.state.documentSignatures.length, 0);
  assert.equal(harness.state.downloadedKeys.length, 0);
  assert.equal(harness.state.generatorCalls.length, 0);
  assert.equal(harness.state.uploadedObjects.length, 0);
});

test("records a signature, consumes invitation and challenge, and closes the signer task", async () => {
  const harness = createHarness();

  const result = await complete(harness);

  assert.equal(result.success, true);
  assert.equal(result.signerTaskStatus, "CLOSED");
  assert.equal(result.envelopeStatus, "SIGNED");
  assert.equal(result.allSignersComplete, true);
  assert.equal(result.nextSignerPending, false);
  assert.equal(result.verificationMethod, "EMAIL_OTP");
  assert.equal(result.finalDocumentStatus, "READY");
  assert.equal(result.finalDocumentNeedsAttention, false);

  assert.equal(harness.state.participant.status, "CLOSED");
  assert.equal(harness.state.participant.signedAt.getTime(), NOW.getTime());
  assert.equal(harness.state.invitation.usedAt.getTime(), NOW.getTime());
  assert.equal(harness.state.challenge.consumedAt.getTime(), NOW.getTime());
  assert.equal(harness.state.envelope.status, "SIGNED");
  assert.ok(harness.state.envelope.finalStorageKey);
  assert.equal(
    harness.state.envelope.finalSha256,
    sha256(harness.finalPdf)
  );
  assert.equal(
    harness.state.envelope.finalisedAt.getTime(),
    NOW.getTime()
  );
  assert.equal(harness.state.uploadedObjects.length, 1);
  assert.equal(harness.state.uploadedObjects[0].contentType, "application/pdf");
  assert.equal(harness.state.verifyCalls.length, 1);
  assert.equal(
    harness.state.verifyCalls[0].expectedChecksum,
    sha256(harness.finalPdf)
  );
  assert.equal(harness.state.generatorCalls.length, 1);
  assert.equal(
    harness.state.verifyCalls[0].expectedSize,
    harness.finalPdf.length
  );
  assert.equal(
    harness.state.verifyCalls[0].expectedContentType,
    "application/pdf"
  );
  assert.match(
    harness.state.uploadedObjects[0].key,
    /^org\/org-1\/signing\/final\/envelope-1\/[0-9a-f-]+\.pdf$/i
  );

  assert.equal(harness.state.signatureEvents.length, 1);
  assert.equal(
    harness.state.signatureEvents[0].documentSha256,
    sha256(PDF)
  );
  assert.equal(
    harness.state.signatureEvents[0].signingIntent,
    "I confirm that I have read and agree to sign this document electronically."
  );
  assert.equal(harness.state.signatureEvents[0].ipAddress, "127.0.0.1");

  assert.ok(
    harness.state.workflowEvents.some(
      (event) => event.eventType === "SIGNATURE_RECORDED"
    )
  );
  assert.ok(
    harness.state.workflowEvents.some(
      (event) => event.eventType === "ALL_SIGNATURES_COMPLETED"
    )
  );
  assert.ok(
    harness.state.workflowEvents.some(
      (event) => event.eventType === "FINAL_DOCUMENT_GENERATED"
    )
  );
});

test("keeps the envelope awaiting signatures when another signatory remains", async () => {
  const harness = createHarness({ multipleSigners: true });

  const result = await complete(harness);

  assert.equal(result.signerTaskStatus, "CLOSED");
  assert.equal(result.envelopeStatus, "AWAITING_SIGNATURES");
  assert.equal(result.allSignersComplete, false);
  assert.equal(result.nextSignerPending, true);
  assert.equal(harness.state.envelope.status, "AWAITING_SIGNATURES");
  assert.equal(harness.state.nextParticipant.status, "PENDING");

  assert.equal(harness.state.invitationHandoffCalls.length, 1);
  assert.deepEqual(harness.state.invitationHandoffCalls[0], {
    organizationId: "org-1",
    envelopeId: "envelope-1",
    invitedById: "sender-1",
    prismaClient: harness.prismaClient,
    now: NOW,
  });
  assert.equal(result.nextInvitationStatus, "SENT");
  assert.equal(result.nextInvitationNeedsAttention, false);
  assert.equal(result.finalDocumentStatus, "NOT_REQUIRED");
  assert.equal(harness.state.generatorCalls.length, 0);
  assert.equal(harness.state.uploadedObjects.length, 0);
});

test("preserves a completed signature when the next invitation email fails", async () => {
  const harness = createHarness({ multipleSigners: true });

  const result = await complete(harness, {
    createInvitation: async () => {
      throw new Error("Simulated email failure");
    },
  });

  assert.equal(result.success, true);
  assert.equal(result.signerTaskStatus, "CLOSED");
  assert.equal(result.envelopeStatus, "AWAITING_SIGNATURES");
  assert.equal(result.nextSignerPending, true);
  assert.equal(result.nextInvitationStatus, "ATTENTION_REQUIRED");
  assert.equal(result.nextInvitationNeedsAttention, true);

  assert.equal(harness.state.signatureEvents.length, 1);
  assert.equal(harness.state.participant.status, "CLOSED");
  assert.equal(harness.state.invitation.usedAt.getTime(), NOW.getTime());
  assert.equal(harness.state.challenge.consumedAt.getTime(), NOW.getTime());
  assert.equal(harness.state.envelope.status, "AWAITING_SIGNATURES");
});


test("preserves the completed signature when final PDF generation fails", async () => {
  const harness = createHarness();

  const result = await complete(harness, {
    finalDocumentGenerator: async () => {
      throw new Error("Simulated PDF generation failure");
    },
  });

  assert.equal(result.success, true);
  assert.equal(result.envelopeStatus, "SIGNED");
  assert.equal(result.signerTaskStatus, "CLOSED");
  assert.equal(result.finalDocumentStatus, "ATTENTION_REQUIRED");
  assert.equal(result.finalDocumentNeedsAttention, true);

  assert.equal(harness.state.participant.status, "CLOSED");
  assert.equal(harness.state.envelope.status, "SIGNED");
  assert.equal(harness.state.signatureEvents.length, 1);
  assert.equal(harness.state.envelope.finalStorageKey, null);

  assert.ok(
    harness.state.workflowEvents.some(
      (event) => event.eventType === "FINAL_DOCUMENT_FAILED"
    )
  );
});
test("stops signing when the downloaded original document checksum does not match", async () => {
  const harness = createHarness({
    documentSha256: "a".repeat(64),
  });

  await assert.rejects(
    complete(harness),
    (error) =>
      error.statusCode === 409 &&
      /checksum does not match/i.test(error.message)
  );

  assert.equal(harness.state.transactionCalls, 0);
  assert.equal(harness.state.signatureEvents.length, 0);
  assert.equal(harness.state.invitation.usedAt, null);
  assert.equal(harness.state.challenge.consumedAt, null);
  assert.equal(harness.state.participant.status, "IDENTITY_VERIFIED");
});

test("rejects an expired invitation before downloading the document", async () => {
  const harness = createHarness({ invitationExpired: true });
  let downloadCalled = false;

  await assert.rejects(
    complete(harness, {
      storageDownloader: async () => {
        downloadCalled = true;
        throw new Error("Should not download");
      },
    }),
    (error) => error.statusCode === 401
  );

  assert.equal(downloadCalled, false);
  assert.equal(harness.state.transactionCalls, 0);
});

test("rejects an invitation that has already been used", async () => {
  const harness = createHarness({ invitationUsed: true });

  await assert.rejects(
    complete(harness),
    (error) => error.statusCode === 401
  );

  assert.equal(harness.state.transactionCalls, 0);
});

test("rejects public signing for Actor-linked agreements", async () => {
  const harness = createHarness({ actorId: "actor-1" });

  await assert.rejects(
    complete(harness),
    (error) =>
      error.statusCode === 409 &&
      /Actor-specific signing authority/i.test(error.message)
  );

  assert.equal(harness.state.transactionCalls, 0);
});

test("rejects signing without explicit confirmation before database access", async () => {
  const harness = createHarness();

  await assert.rejects(
    complete(harness, { confirmSigning: false }),
    (error) => error.statusCode === 400
  );

  assert.equal(harness.state.transactionCalls, 0);
});



