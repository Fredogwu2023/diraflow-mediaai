import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import {
  requestSigningDeliveryAccessOtp,
  verifySigningDeliveryAccessOtp,
} from "./signing-delivery-access.service.js";

const NOW = new Date("2026-12-07T09:00:00.000Z");
const PEPPER = Buffer.alloc(32, 7).toString("base64");
const ACCESS_TOKEN = "test-delivery-access-token-0123456789-abcdef";

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function createHarness(options = {}) {
  const delivery = {
    id: "delivery-1",
    envelopeId: "envelope-1",
    purpose: "FINAL_DISTRIBUTION",
    recipientEmail: "recipient@example.test",
    status: "SENT",
    accessLinkTokenHash: sha256(ACCESS_TOKEN),
    accessLinkExpiresAt: new Date(NOW.getTime() + 7 * 24 * 60 * 60 * 1000),
    envelope: {
      id: "envelope-1",
      organizationId: "org-1",
      title: "Test Agreement",
      status: "SIGNED",
      finalStorageKey: "org/org-1/signing/final/envelope-1/final.pdf",
      finalSha256: "a".repeat(64),
    },
  };

  const state = {
    delivery,
    challenges: [],
    events: [],
    sentEmails: [],
  };

  function matchesChallenge(challenge, where) {
    if (where.id && challenge.id !== where.id) return false;
    if (where.deliveryId && challenge.deliveryId !== where.deliveryId) return false;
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
    documentDelivery: {
      findUnique: async ({ where }) =>
        where.id === delivery.id ? delivery : null,
    },

    documentDeliveryAccessChallenge: {
      count: async ({ where }) =>
        state.challenges.filter((challenge) =>
          challenge.deliveryId === where.deliveryId &&
          challenge.createdAt >= where.createdAt.gte
        ).length,

      create: async ({ data }) => {
        const challenge = {
          createdAt: NOW,
          ...data,
        };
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

    documentDeliveryAccessEvent: {
      create: async ({ data }) => {
        state.events.push(data);
        return data;
      },
    },
  };

  const prismaClient = {
    $transaction: async (callback) => callback(tx),
  };

  const sendEmail = async (input) => {
    state.sentEmails.push(input);

    if (options.failEmail) {
      throw new Error("Simulated email failure.");
    }

    return { accepted: true };
  };

  return { state, prismaClient, sendEmail };
}

function extractOtp(email) {
  const match = email.text.match(/is: (\d{6})/);
  assert.ok(match, "Email should contain a six-digit verification code.");
  return match[1];
}

async function requestOtp(harness, overrides = {}) {
  return requestSigningDeliveryAccessOtp({
    deliveryId: "delivery-1",
    accessToken: ACCESS_TOKEN,
    prismaClient: harness.prismaClient,
    sendEmail: harness.sendEmail,
    pepper: PEPPER,
    now: NOW,
    ...overrides,
  });
}

test("requests a 15-minute delivery OTP sent only to the recorded recipient", async () => {
  const harness = createHarness();
  const result = await requestOtp(harness);
  const challenge = harness.state.challenges[0];
  const email = harness.state.sentEmails[0];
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
  assert.match(challenge.codeDigest, /^[a-f0-9]{64}$/);
  assert.notEqual(challenge.codeDigest, otp);
  assert.equal(email.to, "recipient@example.test");
  assert.equal(email.organizationId, "org-1");
  assert.equal(Object.hasOwn(result, "otp"), false);
  assert.match(email.text, /expires in 15 minutes/);
  assert.match(email.text, /download authorisation expires in 15 minutes/);
  assert.ok(
    harness.state.events.some(
      (event) => event.eventType === "ACCESS_OTP_REQUESTED"
    )
  );
});

test("valid OTP creates a separate 15-minute download authorisation", async () => {
  const harness = createHarness();
  const requested = await requestOtp(harness);
  const otp = extractOtp(harness.state.sentEmails[0]);

  const verified = await verifySigningDeliveryAccessOtp({
    deliveryId: "delivery-1",
    accessToken: ACCESS_TOKEN,
    challengeId: requested.challengeId,
    otp,
    prismaClient: harness.prismaClient,
    pepper: PEPPER,
    now: NOW,
  });

  const challenge = harness.state.challenges[0];

  assert.equal(verified.verified, true);
  assert.equal(typeof verified.downloadToken, "string");
  assert.ok(verified.downloadToken.length >= 32);
  assert.equal(challenge.status, "VERIFIED");
  assert.equal(challenge.verifiedAt.getTime(), NOW.getTime());
  assert.equal(
    challenge.accessExpiresAt.getTime(),
    NOW.getTime() + 15 * 60 * 1000
  );
  assert.equal(
    challenge.accessTokenHash,
    sha256(verified.downloadToken)
  );
  assert.notEqual(challenge.accessTokenHash, verified.downloadToken);
  assert.ok(
    harness.state.events.some(
      (event) => event.eventType === "ACCESS_OTP_VERIFIED"
    )
  );
});

test("incorrect OTP increments attempts and locks after five failures", async () => {
  const harness = createHarness();
  const requested = await requestOtp(harness);

  for (let attempt = 1; attempt <= 5; attempt += 1) {
    await assert.rejects(
      verifySigningDeliveryAccessOtp({
        deliveryId: "delivery-1",
        accessToken: ACCESS_TOKEN,
        challengeId: requested.challengeId,
        otp: "000000",
        prismaClient: harness.prismaClient,
        pepper: PEPPER,
        now: NOW,
      }),
      (error) => error.statusCode === (attempt === 5 ? 429 : 401)
    );
  }

  assert.equal(harness.state.challenges[0].attemptCount, 5);
  assert.equal(harness.state.challenges[0].status, "LOCKED");

  await assert.rejects(
    verifySigningDeliveryAccessOtp({
      deliveryId: "delivery-1",
      accessToken: ACCESS_TOKEN,
      challengeId: requested.challengeId,
      otp: "000000",
      prismaClient: harness.prismaClient,
      pepper: PEPPER,
      now: NOW,
    }),
    (error) => error.statusCode === 401
  );
});

test("limits delivery OTP requests to three per hour", async () => {
  const harness = createHarness();

  await requestOtp(harness);
  await requestOtp(harness);
  await requestOtp(harness);

  await assert.rejects(
    requestOtp(harness),
    (error) => error.statusCode === 429
  );

  assert.equal(harness.state.challenges.length, 3);
  assert.equal(harness.state.sentEmails.length, 3);
});

test("cancels the challenge and records an event when OTP email fails", async () => {
  const harness = createHarness({ failEmail: true });

  await assert.rejects(
    requestOtp(harness),
    (error) => error.statusCode === 502
  );

  assert.equal(harness.state.challenges.length, 1);
  assert.equal(harness.state.challenges[0].status, "CANCELLED");
  assert.ok(
    harness.state.events.some(
      (event) => event.eventType === "ACCESS_OTP_EMAIL_FAILED"
    )
  );
});

test("rejects an invalid or expired access link", async () => {
  const harness = createHarness();

  await assert.rejects(
    requestOtp(harness, { accessToken: "wrong-delivery-access-token-0123456789" }),
    (error) => error.statusCode === 401
  );

  harness.state.delivery.accessLinkExpiresAt =
    new Date(NOW.getTime() - 1000);

  await assert.rejects(
    requestOtp(harness),
    (error) => error.statusCode === 401
  );

  assert.equal(harness.state.challenges.length, 0);
  assert.equal(harness.state.sentEmails.length, 0);
});

test("rejects an expired OTP and records its expiry", async () => {
  const harness = createHarness();
  const requested = await requestOtp(harness);
  const expiredNow = new Date(NOW.getTime() + 16 * 60 * 1000);

  await assert.rejects(
    verifySigningDeliveryAccessOtp({
      deliveryId: "delivery-1",
      accessToken: ACCESS_TOKEN,
      challengeId: requested.challengeId,
      otp: extractOtp(harness.state.sentEmails[0]),
      prismaClient: harness.prismaClient,
      pepper: PEPPER,
      now: expiredNow,
    }),
    (error) => error.statusCode === 401
  );

  assert.equal(harness.state.challenges[0].status, "EXPIRED");
  assert.ok(
    harness.state.events.some(
      (event) => event.eventType === "ACCESS_OTP_EXPIRED"
    )
  );
});