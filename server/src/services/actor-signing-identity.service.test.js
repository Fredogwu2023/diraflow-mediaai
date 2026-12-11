import assert from "node:assert/strict";
import test from "node:test";

import {
  createActorSigningEmailOtp,
  verifyActorSigningEmailOtp,
} from "./actor-signing-identity.service.js";

const pepper = Buffer.alloc(32, 7).toString("base64");
const now = new Date("2026-12-07T10:00:00.000Z");

function createHarness() {
  const state = {
    participant: {
      id: "participant-1",
      envelopeId: "envelope-1",
      userId: "user-1",
      name: "Test Actor",
      email: "actor@example.test",
      signingOrder: 1,
      status: "INVITED",
      identityVerifiedAt: null,
      envelope: {
        id: "envelope-1",
        organizationId: "org-1",
        workspaceId: "workspace-1",
        actorId: "actor-1",
        title: "Actor Agreement",
        status: "AWAITING_SIGNATURES",
        actor: {
          id: "actor-1",
          organizationId: "org-1",
          workspaceId: "workspace-1",
          isActive: true,
        },
        participants: [],
      },
    },
    challenges: [],
    events: [],
  };

  state.participant.envelope.participants = [state.participant];

  function matches(record, where) {
    return Object.entries(where).every(([key, value]) => {
      if (value && typeof value === "object" && !(value instanceof Date)) {
        if ("gte" in value) {
          return record[key] >= value.gte;
        }
        if ("in" in value) {
          return value.in.includes(record[key]);
        }
        return true;
      }

      return record[key] === value;
    });
  }

  const tx = {
    signingParticipant: {
      findFirst: async ({ where }) =>
        matches(state.participant, where) ? state.participant : null,
      updateMany: async ({ where, data }) => {
        if (!matches(state.participant, where)) return { count: 0 };
        Object.assign(state.participant, data);
        return { count: 1 };
      },
    },

    user: {
      findFirst: async ({ where }) =>
        where.id === "user-1" && where.isActive
          ? { id: "user-1" }
          : null,
    },

    actorSigningIdentityChallenge: {
      count: async ({ where }) =>
        state.challenges.filter((challenge) =>
          matches(challenge, where),
        ).length,

      create: async ({ data }) => {
        const challenge = {
          ...data,
          createdAt: now,
        };
        state.challenges.push(challenge);
        return challenge;
      },

      findFirst: async ({ where }) =>
        state.challenges.find((challenge) =>
          matches(challenge, where),
        ) ?? null,

      updateMany: async ({ where, data }) => {
        const matchesFound = state.challenges.filter((challenge) =>
          matches(challenge, where),
        );

        for (const challenge of matchesFound) {
          for (const [key, value] of Object.entries(data)) {
            if (
              value &&
              typeof value === "object" &&
              "increment" in value
            ) {
              challenge[key] += value.increment;
            } else {
              challenge[key] = value;
            }
          }
        }

        return { count: matchesFound.length };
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

function getOtpFromEmail(email) {
  const match = email.text.match(/\b(\d{6})\b/);
  assert.ok(match, "Expected a six-digit OTP in the test email");
  return match[1];
}

const common = {
  organizationId: "org-1",
  workspaceId: "workspace-1",
  envelopeId: "envelope-1",
  participantId: "participant-1",
  userId: "user-1",
  pepper,
  now,
};

test("Actor identity OTP is emailed to the participant's registered address and only its digest is stored", async () => {
  const { state, prismaClient } = createHarness();
  let sentEmail;

  const result = await createActorSigningEmailOtp({
    ...common,
    prismaClient,
    sendEmail: async (email) => {
      sentEmail = email;
    },
  });

  assert.equal(sentEmail.to, "actor@example.test");
  assert.equal(result.verificationMethod, "EMAIL_OTP");
  assert.equal(state.challenges.length, 1);
  assert.equal(state.challenges[0].status, "PENDING");
  assert.equal(state.challenges[0].maxAttempts, 5);
  assert.equal(state.challenges[0].expiresAt.getTime(), now.getTime() + 900000);
  assert.match(state.challenges[0].challengeHash, /^[a-f0-9]{64}$/);
  assert.equal(sentEmail.text.includes(state.challenges[0].challengeHash), false);
  assert.equal(state.events[0].eventType, "ACTOR_IDENTITY_OTP_CREATED");
});

test("correct Actor identity OTP verifies the challenge and participant", async () => {
  const { state, prismaClient } = createHarness();
  let sentEmail;

  const created = await createActorSigningEmailOtp({
    ...common,
    prismaClient,
    sendEmail: async (email) => {
      sentEmail = email;
    },
  });

  const otp = getOtpFromEmail(sentEmail);

  const result = await verifyActorSigningEmailOtp({
    ...common,
    challengeId: created.challengeId,
    otp,
    prismaClient,
  });

  assert.equal(result.verified, true);
  assert.equal(state.challenges[0].status, "VERIFIED");
  assert.equal(state.participant.status, "IDENTITY_VERIFIED");
  assert.equal(
    state.participant.identityVerifiedAt.toISOString(),
    now.toISOString(),
  );
  assert.equal(
    state.events.at(-1).eventType,
    "ACTOR_IDENTITY_EMAIL_VERIFIED",
  );
});

test("incorrect Actor identity OTP increments attempts without verifying the participant", async () => {
  const { state, prismaClient } = createHarness();
  let sentEmail;

  const created = await createActorSigningEmailOtp({
    ...common,
    prismaClient,
    sendEmail: async (email) => {
      sentEmail = email;
    },
  });

  await assert.rejects(
    verifyActorSigningEmailOtp({
      ...common,
      challengeId: created.challengeId,
      otp: getOtpFromEmail(sentEmail) === "000000" ? "000001" : "000000",
      prismaClient,
    }),
    (error) => error.statusCode === 400,
  );

  assert.equal(state.challenges[0].attemptCount, 1);
  assert.equal(state.challenges[0].status, "PENDING");
  assert.equal(state.participant.status, "INVITED");
});

test("Actor identity OTP cannot be requested by a different authenticated user", async () => {
  const { prismaClient } = createHarness();

  await assert.rejects(
    createActorSigningEmailOtp({
      ...common,
      userId: "different-user",
      prismaClient,
      sendEmail: async () => {
        assert.fail("Email must not be sent for an unauthorised user");
      },
    }),
    (error) => error.statusCode === 403,
  );
});

test("Actor identity OTP request limit is three per participant per hour", async () => {
  const { prismaClient } = createHarness();
  let emailCount = 0;

  for (let index = 0; index < 3; index += 1) {
    await createActorSigningEmailOtp({
      ...common,
      prismaClient,
      sendEmail: async () => {
        emailCount += 1;
      },
    });
  }

  await assert.rejects(
    createActorSigningEmailOtp({
      ...common,
      prismaClient,
      sendEmail: async () => {
        emailCount += 1;
      },
    }),
    (error) => error.statusCode === 429,
  );

  assert.equal(emailCount, 3);
});