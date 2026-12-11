import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import {
  createSigningEmailOtp,
  verifySigningEmailOtp,
} from "./signing-otp.service.js";

const NOW = new Date("2026-12-03T18:00:00.000Z");
const PEPPER = Buffer.alloc(32, 7).toString("base64");
const INVITATION_TOKEN = "test-invitation-token-0123456789-abcdef";

function createHarness() {
  const participant = {
    id: "participant-1",
    name: "Test Signer",
    email: "signer@example.test",
    signingOrder: 1,
    status: "INVITED",
    identityVerifiedAt: null,
  };

  const envelope = {
    id: "envelope-1",
    organizationId: "org-1",
    title: "Test Agreement",
    status: "AWAITING_SIGNATURES",
    participants: [participant],
  };

  const invitation = {
    tokenHash: createHash("sha256")
      .update(INVITATION_TOKEN)
      .digest("hex"),
    expiresAt: new Date(NOW.getTime() + 24 * 60 * 60 * 1000),
    usedAt: null,
    revokedAt: null,
    participant: {
      ...participant,
      envelope,
    },
  };

  const state = {
    participant,
    envelope,
    invitation,
    challenges: [],
    events: [],
  };

  function matchesChallenge(challenge, where) {
    if (where.id && challenge.id !== where.id) return false;
    if (where.participantId && challenge.participantId !== where.participantId) return false;
    if (where.status && challenge.status !== where.status) return false;
    if (
      where.attemptCount !== undefined &&
      challenge.attemptCount !== where.attemptCount
    ) return false;
    if (
      where.expiresAt?.gt &&
      !(challenge.expiresAt > where.expiresAt.gt)
    ) return false;

    return true;
  }

  const tx = {
    signingInvitation: {
      findUnique: async ({ where }) =>
        where.tokenHash === invitation.tokenHash ? invitation : null,
    },

    identityChallenge: {
      count: async ({ where }) =>
        state.challenges.filter((challenge) => {
          if (challenge.participantId !== where.participantId) {
            return false;
          }

          return (
            new Date(challenge.createdAt ?? NOW) >=
            where.createdAt.gte
          );
        }).length,

      create: async ({ data }) => {
        const challenge = { ...data };
        state.challenges.push(challenge);
        return challenge;
      },

      findFirst: async ({ where }) =>
        state.challenges.find((challenge) =>
          matchesChallenge(challenge, where)
        ) ?? null,

      updateMany: async ({ where, data }) => {
        const matches = state.challenges.filter((challenge) =>
          matchesChallenge(challenge, where)
        );

        for (const challenge of matches) {
          for (const [key, value] of Object.entries(data)) {
            if (
              value &&
              typeof value === "object" &&
              Object.hasOwn(value, "increment")
            ) {
              challenge[key] += value.increment;
            } else {
              challenge[key] = value;
            }
          }
        }

        return { count: matches.length };
      },
    },

    signingParticipant: {
      updateMany: async ({ where, data }) => {
        const statusMatches =
          !where.status ||
          where.status.in?.includes(participant.status) ||
          where.status === participant.status;

        if (where.id !== participant.id || !statusMatches) {
          return { count: 0 };
        }

        Object.assign(participant, data);
        return { count: 1 };
      },
    },

    signingWorkflowEvent: {
      create: async ({ data }) => {
        state.events.push(data);
        return data;
      },
    },
  };

  const prismaClient = {
    $transaction: async (callback) => callback(tx),
  };

  return { state, prismaClient };
}

function extractOtp(email) {
  const match = email.text.match(/is: (\d{6})/);
  assert.ok(match, "Test email should contain a six-digit OTP");
  return match[1];
}

async function issueOtp(harness, options = {}) {
  let capturedEmail;

  const result = await createSigningEmailOtp({
    invitationToken: INVITATION_TOKEN,
    prismaClient: harness.prismaClient,
    pepper: PEPPER,
    now: NOW,
    sendEmail: async (email) => {
      capturedEmail = email;
    },
    ...options,
  });

  return { result, email: capturedEmail };
}

test("creates a 15-minute OTP challenge with five allowed attempts", async () => {
  const harness = createHarness();
  const { result, email } = await issueOtp(harness);

  const challenge = harness.state.challenges[0];
  const otp = extractOtp(email);

  assert.equal(harness.state.challenges.length, 1);
  assert.equal(challenge.status, "PENDING");
  assert.equal(challenge.attemptCount, 0);
  assert.equal(challenge.maxAttempts, 5);
  assert.equal(
    challenge.expiresAt.getTime(),
    NOW.getTime() + 15 * 60 * 1000
  );
  assert.equal(result.expiresAt.getTime(), challenge.expiresAt.getTime());
  assert.equal(result.challengeId, challenge.id);
  assert.match(otp, /^\d{6}$/);
  assert.match(challenge.challengeHash, /^[a-f0-9]{64}$/);
  assert.notEqual(challenge.challengeHash, otp);
  assert.equal(Object.hasOwn(result, "otp"), false);
  assert.match(email.text, /15 minutes/);
  assert.match(email.html, /15 minutes/);
  assert.ok(
    harness.state.events.some(
      (event) => event.eventType === "IDENTITY_OTP_CREATED"
    )
  );
});

test("verifies a valid OTP and updates participant and audit state", async () => {
  const harness = createHarness();
  const { result, email } = await issueOtp(harness);
  const otp = extractOtp(email);

  const verified = await verifySigningEmailOtp({
    invitationToken: INVITATION_TOKEN,
    challengeId: result.challengeId,
    otp,
    prismaClient: harness.prismaClient,
    pepper: PEPPER,
    now: NOW,
  });

  assert.equal(verified.verified, true);
  assert.equal(verified.participantId, "participant-1");
  assert.equal(verified.envelopeId, "envelope-1");
  assert.equal(verified.verificationMethod, "EMAIL_OTP");
  assert.equal(harness.state.challenges[0].status, "VERIFIED");
  assert.equal(harness.state.participant.status, "IDENTITY_VERIFIED");
  assert.equal(
    harness.state.participant.identityVerifiedAt.getTime(),
    NOW.getTime()
  );
  assert.ok(
    harness.state.events.some(
      (event) => event.eventType === "IDENTITY_EMAIL_VERIFIED"
    )
  );
});

test("locks the challenge after five incorrect attempts", async () => {
  const harness = createHarness();
  const { result } = await issueOtp(harness);

  for (let attempt = 1; attempt <= 4; attempt += 1) {
    await assert.rejects(
      verifySigningEmailOtp({
        invitationToken: INVITATION_TOKEN,
        challengeId: result.challengeId,
        otp: "000000",
        prismaClient: harness.prismaClient,
        pepper: PEPPER,
        now: NOW,
      }),
      (error) => error.statusCode === 400
    );
  }

  await assert.rejects(
    verifySigningEmailOtp({
      invitationToken: INVITATION_TOKEN,
      challengeId: result.challengeId,
      otp: "000000",
      prismaClient: harness.prismaClient,
      pepper: PEPPER,
      now: NOW,
    }),
    (error) => error.statusCode === 429
  );

  assert.equal(harness.state.challenges[0].attemptCount, 5);
  assert.equal(harness.state.challenges[0].status, "LOCKED");
  assert.ok(
    harness.state.events.some(
      (event) => event.eventType === "IDENTITY_OTP_LOCKED"
    )
  );
});

test("expires the challenge at the 15-minute boundary", async () => {
  const harness = createHarness();
  const { result, email } = await issueOtp(harness);

  await assert.rejects(
    verifySigningEmailOtp({
      invitationToken: INVITATION_TOKEN,
      challengeId: result.challengeId,
      otp: extractOtp(email),
      prismaClient: harness.prismaClient,
      pepper: PEPPER,
      now: new Date(NOW.getTime() + 15 * 60 * 1000),
    }),
    (error) => error.statusCode === 410
  );

  assert.equal(harness.state.challenges[0].status, "EXPIRED");
  assert.equal(harness.state.participant.status, "INVITED");
  assert.ok(
    harness.state.events.some(
      (event) => event.eventType === "IDENTITY_OTP_EXPIRED"
    )
  );
});

test("cancels the challenge and records failure when email delivery fails", async () => {
  const harness = createHarness();

  await assert.rejects(
    createSigningEmailOtp({
      invitationToken: INVITATION_TOKEN,
      prismaClient: harness.prismaClient,
      pepper: PEPPER,
      now: NOW,
      sendEmail: async () => {
        throw new Error("Simulated SMTP failure");
      },
    }),
    (error) => error.statusCode === 502
  );

  assert.equal(harness.state.challenges.length, 1);
  assert.equal(harness.state.challenges[0].status, "CANCELLED");
  assert.ok(
    harness.state.events.some(
      (event) => event.eventType === "IDENTITY_OTP_EMAIL_FAILED"
    )
  );
});
test("limits OTP requests to three per participant in a rolling hour", async () => {
  const harness = createHarness();

  for (let request = 0; request < 3; request += 1) {
    await createSigningEmailOtp({
      invitationToken: INVITATION_TOKEN,
      prismaClient: harness.prismaClient,
      pepper: PEPPER,
      now: NOW,
      sendEmail: async () => {},
    });
  }

  assert.equal(harness.state.challenges.length, 3);

  await assert.rejects(
    createSigningEmailOtp({
      invitationToken: INVITATION_TOKEN,
      prismaClient: harness.prismaClient,
      pepper: PEPPER,
      now: NOW,
      sendEmail: async () => {},
    }),
    (error) => error.statusCode === 429
  );

  assert.equal(harness.state.challenges.length, 3);
});

test("retries transient P2034 conflicts without sending duplicate OTP emails", async () => {
  const harness = createHarness();
  const originalTransaction = harness.prismaClient.$transaction;
  let transactionCalls = 0;
  let emailCalls = 0;

  harness.prismaClient.$transaction = async (callback, options) => {
    transactionCalls += 1;

    if (transactionCalls < 3) {
      const error = new Error("Simulated serializable transaction conflict");
      error.code = "P2034";
      throw error;
    }

    return originalTransaction(callback, options);
  };

  const result = await createSigningEmailOtp({
    invitationToken: INVITATION_TOKEN,
    prismaClient: harness.prismaClient,
    pepper: PEPPER,
    now: NOW,
    sendEmail: async () => {
      emailCalls += 1;
    },
  });

  assert.equal(transactionCalls, 3);
  assert.equal(emailCalls, 1);
  assert.equal(harness.state.challenges.length, 1);
  assert.equal(harness.state.challenges[0].id, result.challengeId);
});

test("does not retry non-serialization transaction errors", async () => {
  const harness = createHarness();
  let transactionCalls = 0;

  harness.prismaClient.$transaction = async () => {
    transactionCalls += 1;
    const error = new Error("Simulated database failure");
    error.code = "P2002";
    throw error;
  };

  await assert.rejects(
    createSigningEmailOtp({
      invitationToken: INVITATION_TOKEN,
      prismaClient: harness.prismaClient,
      pepper: PEPPER,
      now: NOW,
      sendEmail: async () => {},
    }),
    (error) => error.code === "P2002"
  );

  assert.equal(transactionCalls, 1);
});
