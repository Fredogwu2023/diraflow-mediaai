import "dotenv/config";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is missing. No test started.");
}

const databaseUrl = new URL(process.env.DATABASE_URL);
databaseUrl.pathname = "/diraflow_mediaai_concurrency_test";
process.env.DATABASE_URL = databaseUrl.toString();

const { prisma } = await import("./src/lib/prisma.js");
const {
  createSigningEmailOtp,
  verifySigningEmailOtp,
} = await import("./src/services/signing-otp.service.js");

const suffix = randomUUID();
const organizationId = randomUUID();
const userId = randomUUID();
const createdEnvelopeIds = [];
const createdParticipantIds = [];

const invitationTokenHash = (token) =>
  createHash("sha256").update(token).digest("hex");

const report = (name, value) => {
  console.log(`${name}:`, JSON.stringify(value));
};

async function createScenario(label) {
  const envelopeId = randomUUID();
  const participantId = randomUUID();
  const token = randomBytes(32).toString("base64url");

  await prisma.signingEnvelope.create({
    data: {
      id: envelopeId,
      organizationId,
      senderId: userId,
      reference: `OTP-${label}-${suffix}`,
      title: `OTP concurrency test ${label}`,
      status: "AWAITING_SIGNATURES",
      documentFilename: "test-only.pdf",
      documentMimeType: "application/pdf",
      documentSizeBytes: 100n,
      documentStorageKey: `test-only/${suffix}/${label}.pdf`,
      documentSha256: "a".repeat(64),
    },
  });
  createdEnvelopeIds.push(envelopeId);

  await prisma.signingParticipant.create({
    data: {
      id: participantId,
      envelopeId,
      name: "Temporary OTP Test Signer",
      email: `otp-${label}-${suffix}@example.invalid`,
      signingOrder: 1,
      status: "INVITED",
    },
  });
  createdParticipantIds.push(participantId);

  await prisma.signingInvitation.create({
    data: {
      participantId,
      tokenHash: invitationTokenHash(token),
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    },
  });

  return { envelopeId, participantId, token };
}

async function requestCode(scenario, emailCapture) {
  return createSigningEmailOtp({
    invitationToken: scenario.token,
    prismaClient: prisma,
    sendEmail: async (message) => {
      emailCapture.push(message);
    },
  });
}

async function run() {
  const rows = await prisma.$queryRaw`
    SELECT current_database() AS name
  `;

  const database = rows[0]?.name;
  if (database !== "diraflow_mediaai_concurrency_test") {
    throw new Error(
      `SAFETY STOP: connected to ${database}; no fixtures will be created.`
    );
  }

  console.log("Verified test database:", database);

  await prisma.user.create({
    data: {
      id: userId,
      email: `otp-test-${suffix}@example.invalid`,
      passwordHash: "test-only-not-a-real-password",
      firstName: "Temporary",
      lastName: "OTP Test",
    },
  });

  await prisma.organization.create({
    data: {
      id: organizationId,
      name: `Temporary OTP Test ${suffix}`,
      slug: `otp-test-${suffix}`,
    },
  });

  // Test 1: concurrent requests and the three-per-hour limit.
  const requestScenario = await createScenario("requests");
  const requestEmails = [];

  const concurrentRequests = await Promise.allSettled(
    Array.from({ length: 3 }, () =>
      requestCode(requestScenario, requestEmails)
    )
  );

  let challengeCount = await prisma.identityChallenge.count({
    where: { participantId: requestScenario.participantId },
  });

  assert.ok(
    challengeCount <= 3,
    `Concurrent requests created ${challengeCount} challenges; maximum is 3.`
  );

  while (challengeCount < 3) {
    await requestCode(requestScenario, requestEmails);
    challengeCount = await prisma.identityChallenge.count({
      where: { participantId: requestScenario.participantId },
    });
  }

  let fourthRequestStatus = null;
  try {
    await requestCode(requestScenario, requestEmails);
  } catch (error) {
    fourthRequestStatus = error.statusCode ?? null;
  }

  assert.equal(
    fourthRequestStatus,
    429,
    "The fourth request in the rolling hour must be rate limited."
  );

  report("Concurrent OTP request outcomes", {
    fulfilled: concurrentRequests.filter((x) => x.status === "fulfilled").length,
    rejected: concurrentRequests.filter((x) => x.status === "rejected").length,
    rejectionDetails: concurrentRequests
      .filter((x) => x.status === "rejected")
      .map((x) => ({
        name: x.reason?.name,
        code: x.reason?.code,
        statusCode: x.reason?.statusCode,
        message: x.reason?.message,
      })),
    challengesCreated: challengeCount,
    fourthRequestStatus,
  });

  // Test 2: concurrent wrong codes must never exceed five attempts.
  const wrongScenario = await createScenario("wrong");
  const wrongEmails = [];
  const wrongRequest = await requestCode(wrongScenario, wrongEmails);
  const wrongOtpMatch = wrongEmails[0]?.text?.match(/\b(\d{6})\b/);

  assert.ok(wrongOtpMatch, "Fake email sender did not capture the test OTP.");

  const wrongOtp = wrongOtpMatch[1] === "999999" ? "888888" : "999999";

  const concurrentWrong = await Promise.allSettled(
    Array.from({ length: 8 }, () =>
      verifySigningEmailOtp({
        invitationToken: wrongScenario.token,
        challengeId: wrongRequest.challengeId,
        otp: wrongOtp,
        prismaClient: prisma,
      })
    )
  );

  let wrongChallenge = await prisma.identityChallenge.findUnique({
    where: { id: wrongRequest.challengeId },
  });

  for (
    let attempt = 0;
    attempt < 6 &&
    wrongChallenge.status === "PENDING" &&
    wrongChallenge.attemptCount < wrongChallenge.maxAttempts;
    attempt++
  ) {
    try {
      await verifySigningEmailOtp({
        invitationToken: wrongScenario.token,
        challengeId: wrongRequest.challengeId,
        otp: wrongOtp,
        prismaClient: prisma,
      });
    } catch {
      // Incorrect codes are expected; inspect the persisted attempt count.
    }

    wrongChallenge = await prisma.identityChallenge.findUnique({
      where: { id: wrongRequest.challengeId },
    });
  }

  assert.ok(
    wrongChallenge.attemptCount <= 5,
    `OTP attempt count exceeded five: ${wrongChallenge.attemptCount}`
  );
  assert.equal(wrongChallenge.attemptCount, 5);
  assert.equal(wrongChallenge.status, "LOCKED");

  report("Concurrent incorrect OTP outcomes", {
    fulfilled: concurrentWrong.filter((x) => x.status === "fulfilled").length,
    rejected: concurrentWrong.filter((x) => x.status === "rejected").length,
    finalAttemptCount: wrongChallenge.attemptCount,
    finalStatus: wrongChallenge.status,
  });

  // Test 3: concurrent valid submissions must verify only once.
  const validScenario = await createScenario("valid");
  const validEmails = [];
  const validRequest = await requestCode(validScenario, validEmails);
  const validOtpMatch = validEmails[0]?.text?.match(/\b(\d{6})\b/);

  assert.ok(validOtpMatch, "Fake email sender did not capture the test OTP.");

  const concurrentValid = await Promise.allSettled(
    Array.from({ length: 5 }, () =>
      verifySigningEmailOtp({
        invitationToken: validScenario.token,
        challengeId: validRequest.challengeId,
        otp: validOtpMatch[1],
        prismaClient: prisma,
      })
    )
  );

  const successfulVerifications = concurrentValid.filter(
    (x) => x.status === "fulfilled" && x.value.verified === true
  ).length;

  const validChallenge = await prisma.identityChallenge.findUnique({
    where: { id: validRequest.challengeId },
  });

  const validParticipant = await prisma.signingParticipant.findUnique({
    where: { id: validScenario.participantId },
  });

  assert.equal(
    successfulVerifications,
    1,
    `Expected exactly one successful verification; got ${successfulVerifications}.`
  );
  assert.equal(validChallenge.status, "VERIFIED");
  assert.equal(validParticipant.status, "IDENTITY_VERIFIED");

  report("Concurrent valid OTP outcomes", {
    fulfilled: successfulVerifications,
    rejected: concurrentValid.filter((x) => x.status === "rejected").length,
    challengeStatus: validChallenge.status,
    participantStatus: validParticipant.status,
  });

  console.log("ALL OTP POSTGRESQL CONCURRENCY CHECKS PASSED.");
}

let testError = null;

try {
  await run();
} catch (error) {
  testError = error;
  console.error("OTP concurrency test failed:", error.message);
} finally {
  try {
    const rows = await prisma.$queryRaw`
      SELECT current_database() AS name
    `;

    if (rows[0]?.name !== "diraflow_mediaai_concurrency_test") {
      throw new Error("Cleanup refused: database identity check failed.");
    }

    if (createdParticipantIds.length) {
      await prisma.identityChallenge.deleteMany({
        where: { participantId: { in: createdParticipantIds } },
      });

      await prisma.signingInvitation.deleteMany({
        where: { participantId: { in: createdParticipantIds } },
      });

      await prisma.signingParticipant.deleteMany({
        where: { id: { in: createdParticipantIds } },
      });
    }

    if (createdEnvelopeIds.length) {
      await prisma.signingWorkflowEvent.deleteMany({
        where: { envelopeId: { in: createdEnvelopeIds } },
      });

      await prisma.signingEnvelope.deleteMany({
        where: { id: { in: createdEnvelopeIds } },
      });
    }

    await prisma.organization.deleteMany({
      where: { id: organizationId },
    });

    await prisma.user.deleteMany({
      where: { id: userId },
    });

    console.log("Temporary test records cleaned up.");
  } catch (cleanupError) {
    console.error("CLEANUP WARNING:", cleanupError.message);
    testError ??= cleanupError;
  }

  await prisma.$disconnect();
}

if (testError) {
  process.exitCode = 1;
}

