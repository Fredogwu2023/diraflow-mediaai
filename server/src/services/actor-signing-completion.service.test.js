import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";

import { completeActorSigning } from "./actor-signing-completion.service.js";

const NOW = new Date("2026-12-07T20:00:00.000Z");
const CHALLENGE_ID = "123e4567-e89b-42d3-a456-426614174000";
const PDF = Buffer.from("%PDF-1.7\nDiraFlow Actor signing test document\n%%EOF\n");

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function createHarness(options = {}) {
  const participant = {
    id: "participant-1",
    envelopeId: "envelope-1",
    userId: "user-1",
    name: "Test Actor",
    email: "actor@example.test",
    signingOrder: 1,
    status: options.participantStatus ?? "IDENTITY_VERIFIED",
    signedAt: null,
    rejectedAt: null,
  };

  const nextParticipant = {
    id: "participant-2",
    envelopeId: "envelope-1",
    userId: "user-2",
    name: "Next Signer",
    email: "next@example.test",
    signingOrder: 2,
    status: "PENDING",
    signedAt: null,
    rejectedAt: null,
  };

  const participants = options.multipleSigners
    ? [participant, nextParticipant]
    : [participant];

  const document = {
    id: "document-1",
    filename: "actor-agreement.pdf",
    mimeType: "application/pdf",
    sizeBytes: BigInt(PDF.length),
    storageKey: "org/org-1/signing/actor-agreement.pdf",
    sha256: sha256(PDF),
    sortOrder: 0,
    title: "Actor Agreement",
    description: null,
  };

  const envelope = {
    id: "envelope-1",
    organizationId: "org-1",
    workspaceId: "workspace-1",
    actorId: "actor-1",
    title: "Actor Agreement",
    reference: "ACT-TEST-001",
    status: "AWAITING_SIGNATURES",
    documentFilename: document.filename,
    documentStorageKey: document.storageKey,
    documentSha256: document.sha256,
    documentMimeType: document.mimeType,
    documentSizeBytes: document.sizeBytes,
    packageSha256: null,
    actor: {
      id: "actor-1",
      organizationId: "org-1",
      workspaceId: "workspace-1",
      isActive: true,
    },
    participants,
    documents: [document],
  };

  participant.envelope = envelope;
  nextParticipant.envelope = envelope;

  const challenge = {
    id: CHALLENGE_ID,
    organizationId: "org-1",
    envelopeId: "envelope-1",
    participantId: "participant-1",
    userId: "user-1",
    status: options.challengeStatus ?? "VERIFIED",
    verificationMethod: "EMAIL_OTP",
    verifiedAt: new Date(NOW.getTime() - 30_000),
    consumedAt: options.consumed ? new Date(NOW.getTime() - 1_000) : null,
    expiresAt: options.expired
      ? new Date(NOW.getTime() - 1)
      : new Date(NOW.getTime() + 10 * 60_000),
  };

  const state = {
    participant,
    nextParticipant,
    envelope,
    document,
    challenge,
    signatureEvents: [],
    documentSignatures: [],
    workflowEvents: [],
    authorityCalls: 0,
    finaliserCalls: 0,
    transactionCalls: 0,
  };

  const tx = {
    signingParticipant: {
      findFirst: async ({ where }) => {
        if (
          where.id !== participant.id ||
          where.envelopeId !== envelope.id ||
          where.userId !== participant.userId
        ) return null;

        return participant;
      },

      updateMany: async ({ where, data }) => {
        if (
          where.id !== participant.id ||
          participant.status !== where.status ||
          participant.signedAt !== where.signedAt
        ) return { count: 0 };

        Object.assign(participant, data);
        return { count: 1 };
      },
    },

    actorSigningIdentityChallenge: {
      findFirst: async ({ where }) => {
        if (
          where.id !== challenge.id ||
          where.organizationId !== challenge.organizationId ||
          where.envelopeId !== challenge.envelopeId ||
          where.participantId !== challenge.participantId ||
          where.userId !== challenge.userId
        ) return null;

        return challenge;
      },

      updateMany: async ({ where, data }) => {
        if (
          where.id !== challenge.id ||
          challenge.status !== where.status ||
          challenge.consumedAt !== where.consumedAt ||
          challenge.expiresAt <= where.expiresAt.gt
        ) return { count: 0 };

        Object.assign(challenge, data);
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
          envelope.status !== where.status
        ) return { count: 0 };

        Object.assign(envelope, data);
        return { count: 1 };
      },
    },
  };

  const prismaClient = {
    signingParticipant: {
      findFirst: async ({ where }) => {
        if (
          where.id !== participant.id ||
          where.envelopeId !== envelope.id ||
          where.userId !== participant.userId
        ) return null;

        return participant;
      },
    },

    actorSigningIdentityChallenge: {
      findFirst: tx.actorSigningIdentityChallenge.findFirst,
    },

    $transaction: async (callback, options) => {
      state.transactionCalls += 1;
      assert.equal(options.isolationLevel, "Serializable");
      return callback(tx);
    },
  };

  const storageDownloader = async ({ filePath }) => {
    const downloadedPdf = options.tampered
      ? Buffer.from(PDF.toString().replace("test document", "evil document"))
      : PDF;

    await writeFile(filePath, downloadedPdf);

    return {
      sizeBytes: PDF.length,
      contentType: "application/pdf",
    };
  };

  const authorityChecker = async ({ envelopeId, participantId, signerUserId, tx: suppliedTx }) => {
    state.authorityCalls += 1;
    assert.equal(envelopeId, envelope.id);
    assert.equal(participantId, participant.id);
    assert.equal(signerUserId, participant.userId);
    assert.equal(suppliedTx, tx);

    if (options.authorityDenied) {
      const error = new Error("Actor signing delegation is no longer active.");
      error.statusCode = 403;
      throw error;
    }

    return {
      authorised: true,
      authorityType: options.ownerAdmin ? "OWNER_ADMIN" : "DELEGATED",
      delegationId: options.ownerAdmin ? null : "delegation-1",
    };
  };

  const documentFinaliser = async (args) => {
    state.finaliserCalls += 1;
    assert.equal(args.envelopeId, envelope.id);
    return {
      status: "READY",
      needsAttention: false,
    };
  };

  return {
    state,
    prismaClient,
    storageDownloader,
    authorityChecker,
    documentFinaliser,
  };
}

const common = {
  organizationId: "org-1",
  workspaceId: "workspace-1",
  envelopeId: "envelope-1",
  participantId: "participant-1",
  userId: "user-1",
  challengeId: CHALLENGE_ID,
  confirmSigning: true,
  now: NOW,
  ipAddress: "127.0.0.1",
  userAgent: "DiraFlow test",
};

function complete(harness, overrides = {}) {
  return completeActorSigning({
    ...common,
    prismaClient: harness.prismaClient,
    storageDownloader: harness.storageDownloader,
    authorityChecker: harness.authorityChecker,
    documentFinaliser: harness.documentFinaliser,
    ...overrides,
  });
}

test("Actor signing requires explicit confirmation before database access", async () => {
  const harness = createHarness();

  await assert.rejects(
    complete(harness, { confirmSigning: false }),
    (error) => error.statusCode === 400,
  );

  assert.equal(harness.state.transactionCalls, 0);
  assert.equal(harness.state.signatureEvents.length, 0);
});

test("Actor signing rejects a task belonging to another authenticated user", async () => {
  const harness = createHarness();

  await assert.rejects(
    complete(harness, { userId: "different-user" }),
    (error) => error.statusCode === 403,
  );

  assert.equal(harness.state.transactionCalls, 0);
  assert.equal(harness.state.signatureEvents.length, 0);
});

test("Actor signing rejects an expired identity challenge", async () => {
  const harness = createHarness({ expired: true });

  await assert.rejects(
    complete(harness),
    (error) => error.statusCode === 409,
  );

  assert.equal(harness.state.transactionCalls, 0);
  assert.equal(harness.state.challenge.consumedAt, null);
});

test("Actor signing rejects an already consumed identity challenge", async () => {
  const harness = createHarness({ consumed: true });

  await assert.rejects(
    complete(harness),
    (error) => error.statusCode === 409,
  );

  assert.equal(harness.state.transactionCalls, 0);
  assert.equal(harness.state.signatureEvents.length, 0);
});

test("Actor signing rejects a participant who has not completed identity verification", async () => {
  const harness = createHarness({ participantStatus: "PENDING" });

  await assert.rejects(
    complete(harness),
    (error) => error.statusCode === 409,
  );

  assert.equal(harness.state.transactionCalls, 0);
});

test("Actor signing stops when the stored PDF checksum does not match", async () => {
  const harness = createHarness({ tampered: true });

  await assert.rejects(
    complete(harness),
    (error) => error.statusCode === 409 &&
      error.message.includes("checksum"),
  );

  assert.equal(harness.state.transactionCalls, 0);
  assert.equal(harness.state.authorityCalls, 0);
  assert.equal(harness.state.signatureEvents.length, 0);
});

test("Actor signing rechecks authority before consuming the challenge", async () => {
  const harness = createHarness({ authorityDenied: true });

  await assert.rejects(
    complete(harness),
    (error) => error.statusCode === 403,
  );

  assert.equal(harness.state.authorityCalls, 1);
  assert.equal(harness.state.challenge.consumedAt, null);
  assert.equal(harness.state.participant.status, "IDENTITY_VERIFIED");
  assert.equal(harness.state.signatureEvents.length, 0);
});

test("successful delegated Actor signing consumes OTP and records linked evidence", async () => {
  const harness = createHarness();

  const result = await complete(harness);

  assert.equal(result.success, true);
  assert.equal(result.signerTaskStatus, "CLOSED");
  assert.equal(result.envelopeStatus, "SIGNED");
  assert.equal(result.allSignersComplete, true);
  assert.equal(result.finalDocumentStatus, "READY");
  assert.equal(result.finalDocumentNeedsAttention, false);

  assert.equal(harness.state.challenge.consumedAt.toISOString(), NOW.toISOString());
  assert.equal(harness.state.participant.status, "CLOSED");
  assert.equal(harness.state.participant.signedAt.toISOString(), NOW.toISOString());

  assert.equal(harness.state.signatureEvents.length, 1);
  const event = harness.state.signatureEvents[0];

  assert.equal(event.actorIdentityChallengeId, CHALLENGE_ID);
  assert.equal(event.identityChallengeId, undefined);
  assert.equal(event.evidenceMetadata.authorityType, "DELEGATED");
  assert.equal(event.evidenceMetadata.delegationId, "delegation-1");
  assert.equal(event.verificationMethod, "EMAIL_OTP");

  assert.equal(harness.state.documentSignatures.length, 1);
  assert.equal(
    harness.state.documentSignatures[0].signingDocumentId,
    "document-1",
  );

  assert.equal(harness.state.finaliserCalls, 1);
  assert.equal(
    harness.state.workflowEvents.some(
      (event) => event.eventType === "ACTOR_SIGNATURE_RECORDED",
    ),
    true,
  );
  assert.equal(
    harness.state.workflowEvents.some(
      (event) => event.eventType === "ALL_SIGNATURES_COMPLETED",
    ),
    true,
  );
});

test("Owner/Admin Actor signing records the non-delegated authority type", async () => {
  const harness = createHarness({ ownerAdmin: true });

  await complete(harness);

  assert.equal(
    harness.state.signatureEvents[0].evidenceMetadata.authorityType,
    "OWNER_ADMIN",
  );
  assert.equal(
    harness.state.signatureEvents[0].evidenceMetadata.delegationId,
    null,
  );
});

test("an earlier signer closes only their task and does not finalise the package", async () => {
  const harness = createHarness({ multipleSigners: true });

  const result = await complete(harness);

  assert.equal(result.signerTaskStatus, "CLOSED");
  assert.equal(result.envelopeStatus, "AWAITING_SIGNATURES");
  assert.equal(result.allSignersComplete, false);
  assert.equal(result.nextParticipantId, "participant-2");
  assert.equal(harness.state.finaliserCalls, 0);
  assert.equal(harness.state.envelope.status, "AWAITING_SIGNATURES");
  assert.equal(harness.state.challenge.consumedAt.toISOString(), NOW.toISOString());
});

test("email verification notice does not claim government identity verification", async () => {
  const harness = createHarness();

  const result = await complete(harness);

  assert.match(
    result.identityVerificationNotice,
    /not government identity verification/i,
  );
});
