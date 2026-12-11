import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PDFDocument } from "pdf-lib";

import {
  requestDocumentGovernanceReturnOtp,
  verifyDocumentGovernanceReturnOtp,
  prepareDocumentGovernanceReturnDownload,
  recordDocumentGovernanceReturnDownloadEvent,
  DocumentGovernanceReturnAccessError,
} from "./document-governance-return-access.service.js";

const NOW = new Date("2026-12-08T10:00:00.000Z");
const PEPPER = Buffer.alloc(32, 9).toString("base64");
const LINK_TOKEN = "test-governance-return-link-token-0123456789";
const DOWNLOAD_TOKEN = "test-governance-download-token-0123456789";

const pdfDocument = await PDFDocument.create();
pdfDocument.addPage([600, 800]);
const SOURCE_PDF = Buffer.from(await pdfDocument.save());
const SOURCE_SHA256 = createHash("sha256").update(SOURCE_PDF).digest("hex");

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function createHarness() {
  const sourceVersion = {
    id: "source-version-1",
    workflowId: "workflow-1",
    filename: "original-submission.pdf",
    mimeType: "application/pdf",
    sizeBytes: BigInt(SOURCE_PDF.length),
    storageKey: "org/org-1/document-governance/sources/source-1",
    sha256: SOURCE_SHA256,
    isApprovalCopy: false,
  };

  const workflow = {
    id: "workflow-1",
    organizationId: "org-1",
    createdById: "creator-1",
    reference: "DG-2026-001",
    status: "REJECTED",
    createdBy: {
      id: "creator-1",
      email: "creator@example.test",
      isActive: true,
    },
  };

  const documentReturn = {
    id: "return-1",
    workflowId: workflow.id,
    sourceVersionId: sourceVersion.id,
    recipientUserId: "creator-1",
    recipientEmail: "creator@example.test",
    linkTokenHash: sha256(LINK_TOKEN),
    linkExpiresAt: new Date(NOW.getTime() + 7 * 24 * 60 * 60 * 1000),
    status: "SENT",
    downloadedAt: null,
    workflow,
    sourceVersion,
  };

  const state = {
    documentReturn,
    sourceVersion,
    challenges: [],
    events: [],
    sentEmails: [],
    storageObjects: new Map([
      [sourceVersion.storageKey, SOURCE_PDF],
    ]),
    transactionOptions: [],
  };

  function matchesChallenge(challenge, where = {}) {
    if (where.id && challenge.id !== where.id) return false;
    if (where.returnId && challenge.returnId !== where.returnId) return false;
    if (typeof where.status === "string" && challenge.status !== where.status) return false;
    if (
      where.status?.in &&
      !where.status.in.includes(challenge.status)
    ) return false;
    if (
      where.accessTokenHash !== undefined &&
      challenge.accessTokenHash !== where.accessTokenHash
    ) return false;
    if (
      where.attemptCount !== undefined &&
      challenge.attemptCount !== where.attemptCount
    ) return false;
    if (
      where.expiresAt?.gt &&
      !(challenge.expiresAt > where.expiresAt.gt)
    ) return false;
    if (
      where.accessExpiresAt?.gt &&
      !(challenge.accessExpiresAt > where.accessExpiresAt.gt)
    ) return false;
    if (
      where.downloadedAt === null &&
      challenge.downloadedAt !== null
    ) return false;

    return true;
  }

  const tx = {
    documentGovernanceReturn: {
      findUnique: async ({ where }) => {
        if (where.id) {
          return where.id === documentReturn.id ? documentReturn : null;
        }
        if (where.linkTokenHash) {
          return where.linkTokenHash === documentReturn.linkTokenHash
            ? documentReturn
            : null;
        }
        return null;
      },

      updateMany: async ({ where, data }) => {
        if (
          where.id !== documentReturn.id ||
          (where.status && documentReturn.status !== where.status) ||
          (where.downloadedAt === null && documentReturn.downloadedAt !== null)
        ) return { count: 0 };

        Object.assign(documentReturn, data);
        return { count: 1 };
      },
    },

    documentGovernanceReturnChallenge: {
      count: async ({ where }) =>
        state.challenges.filter((challenge) =>
          challenge.returnId === where.returnId &&
          challenge.createdAt >= where.createdAt.gte
        ).length,

      create: async ({ data }) => {
        const challenge = { createdAt: NOW, downloadedAt: null, ...data };
        state.challenges.push(challenge);
        return challenge;
      },

      findFirst: async ({ where, include }) => {
        const challenge = state.challenges.find((item) =>
          matchesChallenge(item, where)
        ) ?? null;

        if (!challenge) return null;

        if (include?.documentReturn) {
          return {
            ...challenge,
            documentReturn: state.documentReturn,
          };
        }

        return challenge;
      },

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

    documentGovernanceReturnEvent: {
      create: async ({ data }) => {
        const event = { id: `event-${state.events.length + 1}`, ...data };
        state.events.push(event);
        return event;
      },
    },
  };

  const prismaClient = {
    ...tx,
    $transaction: async (callback, options) => {
      state.transactionOptions.push(options);
      return callback(tx);
    },
  };

  const storageClient = {
    downloadStoredObjectToFile: async ({ key, filePath }) => {
      const object = state.storageObjects.get(key);
      if (!object) throw new Error("Stored object not found.");
      await writeFile(filePath, object);
      return { key, filePath, sizeBytes: object.length };
    },
  };

  const emailSender = async (message) => {
    state.sentEmails.push(message);
    return { accepted: true };
  };

  return {
    state,
    prismaClient,
    storageClient,
    emailSender,
  };
}

async function expectServiceError(promise, code, statusCode) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof DocumentGovernanceReturnAccessError);
    assert.equal(error.code, code);
    if (statusCode !== undefined) {
      assert.equal(error.statusCode, statusCode);
    }
    return true;
  });
}


// OTP REQUEST TESTS

test("requests an email OTP for the original document creator", async () => {
  const h = createHarness();

  const result = await requestDocumentGovernanceReturnOtp({
    token: LINK_TOKEN,
    prismaClient: h.prismaClient,
    emailSender: h.emailSender,
    pepper: PEPPER,
    now: NOW,
  });

  assert.equal(result.verificationMethod, "EMAIL_OTP");
  assert.equal(h.state.sentEmails.length, 1);
  assert.equal(h.state.sentEmails[0].to, "creator@example.test");
  assert.equal(h.state.challenges.length, 1);
  assert.equal(h.state.challenges[0].status, "PENDING");
  assert.equal(h.state.challenges[0].maxAttempts, 5);
  assert.equal(h.state.events[0].eventType, "RETURN_ACCESS_OTP_REQUESTED");
  assert.equal(h.state.transactionOptions[0].isolationLevel, "Serializable");
  assert.equal(h.state.challenges[0].codeDigest.includes(
    h.state.sentEmails[0].text.match(/\d{6}/)?.[0] || "never"
  ), false);
});

test("a new OTP request cancels earlier pending and verified challenges", async () => {
  const h = createHarness();

  h.state.challenges.push(
    {
      id: "old-pending",
      returnId: "return-1",
      status: "PENDING",
      createdAt: NOW,
      attemptCount: 0,
    },
    {
      id: "old-verified",
      returnId: "return-1",
      status: "VERIFIED",
      createdAt: NOW,
      attemptCount: 0,
      accessTokenHash: "a".repeat(64),
      accessExpiresAt: new Date(NOW.getTime() + 60000),
    }
  );

  await requestDocumentGovernanceReturnOtp({
    token: LINK_TOKEN,
    prismaClient: h.prismaClient,
    emailSender: h.emailSender,
    pepper: PEPPER,
    now: NOW,
  });

  assert.equal(h.state.challenges[0].status, "CANCELLED");
  assert.equal(h.state.challenges[1].status, "CANCELLED");
  assert.equal(h.state.challenges[1].accessTokenHash, null);
  assert.equal(h.state.challenges[1].accessExpiresAt, null);
  assert.equal(h.state.challenges[2].status, "PENDING");
});

test("enforces the hourly OTP request limit", async () => {
  const h = createHarness();

  for (let index = 0; index < 3; index += 1) {
    h.state.challenges.push({
      id: `recent-${index}`,
      returnId: "return-1",
      status: "CANCELLED",
      createdAt: new Date(NOW.getTime() - index * 1000),
    });
  }

  await expectServiceError(
    requestDocumentGovernanceReturnOtp({
      token: LINK_TOKEN,
      prismaClient: h.prismaClient,
      emailSender: h.emailSender,
      pepper: PEPPER,
      now: NOW,
    }),
    "OTP_RATE_LIMITED",
    429
  );

  assert.equal(h.state.sentEmails.length, 0);
});

test("cancels the challenge and records an event when OTP email delivery fails", async () => {
  const h = createHarness();

  await expectServiceError(
    requestDocumentGovernanceReturnOtp({
      token: LINK_TOKEN,
      prismaClient: h.prismaClient,
      emailSender: async () => {
        const error = new Error("SMTP credentials must not leak");
        error.code = "SMTP_UNAVAILABLE";
        throw error;
      },
      pepper: PEPPER,
      now: NOW,
    }),
    "OTP_DELIVERY_FAILED",
    502
  );

  assert.equal(h.state.challenges.length, 1);
  assert.equal(h.state.challenges[0].status, "CANCELLED");
  assert.equal(
    h.state.events.at(-1).eventType,
    "RETURN_ACCESS_OTP_DELIVERY_FAILED"
  );
  assert.equal(
    h.state.events.at(-1).metadata.failureCode,
    "SMTP_UNAVAILABLE"
  );
});

test("rejects an invalid return link before querying the database", async () => {
  const h = createHarness();

  await expectServiceError(
    requestDocumentGovernanceReturnOtp({
      token: "short",
      prismaClient: h.prismaClient,
      emailSender: h.emailSender,
      pepper: PEPPER,
      now: NOW,
    }),
    "INVALID_RETURN_LINK",
    400
  );

  assert.equal(h.state.challenges.length, 0);
});

test("rejects an invalid OTP format", async () => {
  const h = createHarness();

  await expectServiceError(
    verifyDocumentGovernanceReturnOtp({
      token: LINK_TOKEN,
      challengeId: "challenge-1",
      otp: "12345",
      prismaClient: h.prismaClient,
      pepper: PEPPER,
      now: NOW,
    }),
    "INVALID_OTP_INPUT",
    400
  );
});

test("increments incorrect OTP attempts and locks after the fifth failure", async () => {
  const h = createHarness();

  const request = await requestDocumentGovernanceReturnOtp({
    token: LINK_TOKEN,
    prismaClient: h.prismaClient,
    emailSender: h.emailSender,
    pepper: PEPPER,
    now: NOW,
  });

  const challenge = h.state.challenges[0];
  const sentOtp = h.state.sentEmails[0].text.match(/\b\d{6}\b/)?.[0];
  assert.ok(sentOtp);

  for (let attempt = 1; attempt <= 4; attempt += 1) {
    await expectServiceError(
      verifyDocumentGovernanceReturnOtp({
        token: LINK_TOKEN,
        challengeId: request.challengeId,
        otp: sentOtp === "000000" ? "999999" : "000000",
        prismaClient: h.prismaClient,
        pepper: PEPPER,
        now: NOW,
      }),
      "OTP_INVALID",
      401
    );
  }

  assert.equal(challenge.attemptCount, 4);
  assert.equal(challenge.status, "PENDING");

  await expectServiceError(
    verifyDocumentGovernanceReturnOtp({
      token: LINK_TOKEN,
      challengeId: request.challengeId,
      otp: sentOtp === "000000" ? "999999" : "000000",
      prismaClient: h.prismaClient,
      pepper: PEPPER,
      now: NOW,
    }),
    "OTP_ATTEMPTS_EXCEEDED",
    429
  );

  assert.equal(challenge.attemptCount, 5);
  assert.equal(challenge.status, "LOCKED");
  assert.equal(
    h.state.events.at(-1).eventType,
    "RETURN_ACCESS_OTP_LOCKED"
  );
});

test("verifies the emailed OTP and issues a separate short-lived download token", async () => {
  const h = createHarness();

  const request = await requestDocumentGovernanceReturnOtp({
    token: LINK_TOKEN,
    prismaClient: h.prismaClient,
    emailSender: h.emailSender,
    pepper: PEPPER,
    now: NOW,
  });

  const otp = h.state.sentEmails[0].text.match(/\b\d{6}\b/)?.[0];
  assert.ok(otp);

  const result = await verifyDocumentGovernanceReturnOtp({
    token: LINK_TOKEN,
    challengeId: request.challengeId,
    otp,
    prismaClient: h.prismaClient,
    pepper: PEPPER,
    now: NOW,
  });

  assert.equal(result.verified, true);
  assert.equal(typeof result.downloadToken, "string");
  assert.ok(result.downloadToken.length >= 32);
  assert.equal(result.accessExpiresAt.getTime(), NOW.getTime() + 15 * 60 * 1000);

  const challenge = h.state.challenges[0];
  assert.equal(challenge.status, "VERIFIED");
  assert.equal(challenge.accessTokenHash, sha256(result.downloadToken));
  assert.equal(challenge.accessTokenHash === result.downloadToken, false);
  assert.equal(
    h.state.events.at(-1).eventType,
    "RETURN_ACCESS_OTP_VERIFIED"
  );
});



// DOWNLOAD PREPARATION TESTS

async function createVerifiedDownloadAccess(h) {
  const challenge = {
    id: "download-challenge-1",
    returnId: "return-1",
    recipientEmail: "creator@example.test",
    status: "VERIFIED",
    attemptCount: 0,
    maxAttempts: 5,
    expiresAt: new Date(NOW.getTime() + 15 * 60 * 1000),
    verifiedAt: NOW,
    accessTokenHash: sha256(DOWNLOAD_TOKEN),
    accessExpiresAt: new Date(NOW.getTime() + 15 * 60 * 1000),
    downloadedAt: null,
    createdAt: NOW,
  };

  h.state.challenges.push(challenge);
  return challenge;
}

test("prepares the original PDF and consumes the download token once", async () => {
  const h = createHarness();
  const challenge = await createVerifiedDownloadAccess(h);
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), "dg-return-test-"));

  try {
    const result = await prepareDocumentGovernanceReturnDownload({
      downloadToken: DOWNLOAD_TOKEN,
      prismaClient: h.prismaClient,
      storageClient: h.storageClient,
      tempDirectory,
      now: NOW,
    });

    assert.equal(result.returnId, "return-1");
    assert.equal(result.reference, "DG-2026-001");
    assert.equal(result.filename, "original-submission.pdf");
    assert.equal(result.sizeBytes, SOURCE_PDF.length);
    assert.deepEqual(await readFile(result.filePath), SOURCE_PDF);

    assert.equal(challenge.downloadedAt.getTime(), NOW.getTime());
    assert.equal(challenge.accessTokenHash, null);
    assert.equal(challenge.accessExpiresAt, null);
    assert.equal(h.state.documentReturn.status, "DOWNLOADED");
    assert.equal(h.state.documentReturn.downloadedAt.getTime(), NOW.getTime());
    assert.equal(
      h.state.events.at(-1).eventType,
      "RETURN_DOWNLOAD_AUTHORISED"
    );

    await assert.rejects(
      prepareDocumentGovernanceReturnDownload({
        downloadToken: DOWNLOAD_TOKEN,
        prismaClient: h.prismaClient,
        storageClient: h.storageClient,
        tempDirectory,
        now: NOW,
      }),
      (error) => error.code === "DOWNLOAD_AUTHORIZATION_UNAVAILABLE"
    );

    await result.cleanup();
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});

test("does not consume download authorisation when storage retrieval fails", async () => {
  const h = createHarness();
  const challenge = await createVerifiedDownloadAccess(h);
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), "dg-return-test-"));

  try {
    await assert.rejects(
      prepareDocumentGovernanceReturnDownload({
        downloadToken: DOWNLOAD_TOKEN,
        prismaClient: h.prismaClient,
        storageClient: {
          downloadStoredObjectToFile: async () => {
            throw new Error("Storage unavailable");
          },
        },
        tempDirectory,
        now: NOW,
      }),
      /Storage unavailable/
    );

    assert.equal(challenge.status, "VERIFIED");
    assert.equal(challenge.accessTokenHash, sha256(DOWNLOAD_TOKEN));
    assert.equal(challenge.downloadedAt, null);
    assert.equal(h.state.documentReturn.status, "SENT");
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});

test("does not consume download authorisation when the source checksum is invalid", async () => {
  const h = createHarness();
  const challenge = await createVerifiedDownloadAccess(h);
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), "dg-return-test-"));

  h.state.storageObjects.set(
    h.state.sourceVersion.storageKey,
    Buffer.from("%PDF-corrupted-content")
  );

  try {
    await expectServiceError(
      prepareDocumentGovernanceReturnDownload({
        downloadToken: DOWNLOAD_TOKEN,
        prismaClient: h.prismaClient,
        storageClient: h.storageClient,
        tempDirectory,
        now: NOW,
      }),
      "RETURN_DOCUMENT_INTEGRITY_FAILED",
      409
    );

    assert.equal(challenge.status, "VERIFIED");
    assert.equal(challenge.accessTokenHash, sha256(DOWNLOAD_TOKEN));
    assert.equal(challenge.downloadedAt, null);
    assert.equal(h.state.documentReturn.status, "SENT");
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});

test("rejects a source PDF whose stored size does not match the downloaded file", async () => {
  const h = createHarness();
  const challenge = await createVerifiedDownloadAccess(h);
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), "dg-return-test-"));

  h.state.sourceVersion.sizeBytes = BigInt(SOURCE_PDF.length + 1);

  try {
    await expectServiceError(
      prepareDocumentGovernanceReturnDownload({
        downloadToken: DOWNLOAD_TOKEN,
        prismaClient: h.prismaClient,
        storageClient: h.storageClient,
        tempDirectory,
        now: NOW,
      }),
      "RETURN_DOCUMENT_SIZE_MISMATCH",
      409
    );

    assert.equal(challenge.accessTokenHash, sha256(DOWNLOAD_TOKEN));
    assert.equal(challenge.downloadedAt, null);
    assert.equal(h.state.documentReturn.status, "SENT");
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
});

test("rejects expired download authorisation", async () => {
  const h = createHarness();
  const challenge = await createVerifiedDownloadAccess(h);
  challenge.accessExpiresAt = new Date(NOW.getTime() - 1000);

  await expectServiceError(
    prepareDocumentGovernanceReturnDownload({
      downloadToken: DOWNLOAD_TOKEN,
      prismaClient: h.prismaClient,
      storageClient: h.storageClient,
      now: NOW,
    }),
    "DOWNLOAD_AUTHORIZATION_UNAVAILABLE",
    410
  );

  assert.equal(challenge.accessTokenHash, sha256(DOWNLOAD_TOKEN));
  assert.equal(h.state.documentReturn.status, "SENT");
});

test("records only allowed download completion and failure events", async () => {
  const h = createHarness();

  await recordDocumentGovernanceReturnDownloadEvent({
    returnId: "return-1",
    eventType: "RETURN_DOWNLOAD_COMPLETED",
    ipAddress: "192.0.2.10",
    userAgent: "Test client",
    prismaClient: h.prismaClient,
  });

  await recordDocumentGovernanceReturnDownloadEvent({
    returnId: "return-1",
    eventType: "RETURN_DOWNLOAD_FAILED",
    ipAddress: "x".repeat(150),
    userAgent: "y".repeat(600),
    prismaClient: h.prismaClient,
  });

  assert.equal(h.state.events.length, 2);
  assert.equal(h.state.events[0].ipAddress, "192.0.2.10");
  assert.equal(h.state.events[1].ipAddress.length, 100);
  assert.equal(h.state.events[1].userAgent.length, 500);

  await expectServiceError(
    recordDocumentGovernanceReturnDownloadEvent({
      returnId: "return-1",
      eventType: "RETURN_ACCESS_OTP_VERIFIED",
      prismaClient: h.prismaClient,
    }),
    "INVALID_DOWNLOAD_EVENT",
    400
  );
});

