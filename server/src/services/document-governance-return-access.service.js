import {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { createWriteStream } from "node:fs";
import { prisma } from "../lib/prisma.js";
import {
  downloadStoredObjectToFile,
} from "./storage.service.js";
import { sendOrganizationEmail } from "./organization-email.service.js";

const OTP_LIFETIME_MS = 15 * 60 * 1000;
const DOWNLOAD_LIFETIME_MS = 15 * 60 * 1000;
const MAX_OTP_ATTEMPTS = 5;
const MAX_REQUESTS_PER_HOUR = 3;
const MAX_TRANSACTION_RETRIES = 3;

export class DocumentGovernanceReturnAccessError extends Error {
  constructor(code, message, statusCode = 400) {
    super(message);
    this.name = "DocumentGovernanceReturnAccessError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function fail(code, message, statusCode = 400) {
  throw new DocumentGovernanceReturnAccessError(code, message, statusCode);
}

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function requiredPepper(value = process.env.SIGNING_OTP_PEPPER) {
  if (typeof value !== "string") {
    fail("OTP_CONFIGURATION_ERROR", "Verification is unavailable.", 503);
  }

  let decoded;

  try {
    decoded = Buffer.from(value, "base64");
  } catch {
    fail("OTP_CONFIGURATION_ERROR", "Verification is unavailable.", 503);
  }

  if (
    decoded.length !== 32 ||
    decoded.toString("base64") !== value
  ) {
    fail("OTP_CONFIGURATION_ERROR", "Verification is unavailable.", 503);
  }

  return decoded;
}

function otpDigest(pepper, { returnId, challengeId, recipientEmail, otp }) {
  return createHmac("sha256", pepper)
    .update(
      `${returnId}:${challengeId}:${recipientEmail.toLowerCase()}:${otp}`,
      "utf8"
    )
    .digest("hex");
}

function safeEqualHex(left, right) {
  if (
    typeof left !== "string" ||
    typeof right !== "string" ||
    !/^[a-f0-9]{64}$/i.test(left) ||
    !/^[a-f0-9]{64}$/i.test(right)
  ) {
    return false;
  }

  return timingSafeEqual(
    Buffer.from(left, "hex"),
    Buffer.from(right, "hex")
  );
}

function validateLinkToken(token) {
  if (
    typeof token !== "string" ||
    token.length < 32 ||
    token.length > 256
  ) {
    fail("INVALID_RETURN_LINK", "A valid return link is required.", 400);
  }
}

function validateAccessToken(token) {
  if (
    typeof token !== "string" ||
    token.length < 32 ||
    token.length > 256
  ) {
    fail(
      "INVALID_DOWNLOAD_TOKEN",
      "A valid download authorisation is required.",
      400
    );
  }
}

function assertReturnEligible(documentReturn, now) {
  if (
    !documentReturn ||
    documentReturn.status !== "SENT" ||
    documentReturn.linkExpiresAt <= now ||
    documentReturn.downloadedAt
  ) {
    fail(
      "RETURN_UNAVAILABLE",
      "This document return link is unavailable or has expired.",
      410
    );
  }

  const workflow = documentReturn.workflow;
  const creator = workflow?.createdBy;

  if (
    workflow?.status !== "REJECTED" ||
    !creator?.isActive ||
    creator.id !== documentReturn.recipientUserId ||
    creator.id !== workflow.createdById ||
    typeof creator.email !== "string" ||
    creator.email.toLowerCase() !==
      documentReturn.recipientEmail.toLowerCase() ||
    creator.email.toLowerCase() !==
      documentReturn.recipientEmail.toLowerCase()
  ) {
    fail(
      "RETURN_RECIPIENT_INVALID",
      "This document return is not available to this recipient.",
      403
    );
  }

  const source = documentReturn.sourceVersion;

  if (
    !source ||
    source.workflowId !== workflow.id ||
    source.isApprovalCopy ||
    source.mimeType !== "application/pdf" ||
    !source.storageKey ||
    !/^[a-f0-9]{64}$/i.test(source.sha256 || "") ||
    Number(source.sizeBytes) < 5
  ) {
    fail(
      "RETURN_DOCUMENT_INVALID",
      "The original submitted document is unavailable.",
      409
    );
  }
}

async function serializable(prismaClient, callback) {
  for (let attempt = 0; attempt < MAX_TRANSACTION_RETRIES; attempt += 1) {
    try {
      return await prismaClient.$transaction(
        callback,
        { isolationLevel: "Serializable" }
      );
    } catch (error) {
      if (error?.code !== "P2034" || attempt === MAX_TRANSACTION_RETRIES - 1) {
        throw error;
      }
    }
  }
}

async function calculateFileSha256(filePath) {
  const hash = createHash("sha256");

  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }

  return hash.digest("hex");
}

async function hasPdfHeader(filePath) {
  const handle = await import("node:fs/promises").then(
    ({ open }) => open(filePath, "r")
  );

  try {
    const buffer = Buffer.alloc(5);
    const { bytesRead } = await handle.read(buffer, 0, 5, 0);
    return bytesRead === 5 && buffer.toString("ascii") === "%PDF-";
  } finally {
    await handle.close();
  }
}

export async function requestDocumentGovernanceReturnOtp({
  token,
  prismaClient = prisma,
  emailSender = sendOrganizationEmail,
  pepper: pepperValue,
  now = new Date(),
}) {
  validateLinkToken(token);

  if (!prismaClient || typeof emailSender !== "function") {
    fail("SERVICE_CONFIGURATION_ERROR", "Verification is unavailable.", 503);
  }

  const pepper = requiredPepper(pepperValue);
  const linkTokenHash = sha256(token);

  const prepared = await serializable(prismaClient, async (tx) => {
    const documentReturn = await tx.documentGovernanceReturn.findUnique({
      where: { linkTokenHash },
      include: {
        workflow: {
          include: { createdBy: true },
        },
        sourceVersion: true,
      },
    });

    assertReturnEligible(documentReturn, now);

    const requestCount = await tx.documentGovernanceReturnChallenge.count({
      where: {
        returnId: documentReturn.id,
        createdAt: { gte: new Date(now.getTime() - 60 * 60 * 1000) },
      },
    });

    if (requestCount >= MAX_REQUESTS_PER_HOUR) {
      fail(
        "OTP_RATE_LIMITED",
        "Too many verification code requests. Try again later.",
        429
      );
    }

    await tx.documentGovernanceReturnChallenge.updateMany({
      where: {
        returnId: documentReturn.id,
        status: { in: ["PENDING", "VERIFIED"] },
      },
      data: {
        status: "CANCELLED",
        accessTokenHash: null,
        accessExpiresAt: null,
      },
    });

    const challengeId = randomUUID();
    const otp = String(randomInt(100000, 1000000));
    const expiresAt = new Date(now.getTime() + OTP_LIFETIME_MS);
    const recipientEmail = documentReturn.recipientEmail;

    await tx.documentGovernanceReturnChallenge.create({
      data: {
        id: challengeId,
        returnId: documentReturn.id,
        recipientEmail,
        codeDigest: otpDigest(pepper, {
          returnId: documentReturn.id,
          challengeId,
          recipientEmail,
          otp,
        }),
        status: "PENDING",
        attemptCount: 0,
        maxAttempts: MAX_OTP_ATTEMPTS,
        expiresAt,
      },
    });

    await tx.documentGovernanceReturnEvent.create({
      data: {
        returnId: documentReturn.id,
        eventType: "RETURN_ACCESS_OTP_REQUESTED",
        metadata: { challengeId, expiresAt: expiresAt.toISOString() },
      },
    });

    return {
      returnId: documentReturn.id,
      organizationId: documentReturn.workflow.organizationId,
      recipientEmail,
      challengeId,
      otp,
      expiresAt,
    };
  });

  try {
    await emailSender({
      organizationId: prepared.organizationId,
      to: prepared.recipientEmail,
      subject: "Verify access to your returned document",
      text:
        `Your document return verification code is: ${prepared.otp}\n\n` +
        "It expires in 15 minutes. After verification, download authorisation " +
        "also expires in 15 minutes. If you did not request this code, ignore this email.",
      html:
        `<p>Your document return verification code is: ` +
        `<strong>${prepared.otp}</strong></p>` +
        "<p>It expires in 15 minutes. Download authorisation also expires " +
        "in 15 minutes.</p>",
    });
  } catch (error) {
    await serializable(prismaClient, async (tx) => {
      await tx.documentGovernanceReturnChallenge.updateMany({
        where: {
          id: prepared.challengeId,
          returnId: prepared.returnId,
          status: "PENDING",
        },
        data: { status: "CANCELLED" },
      });

      await tx.documentGovernanceReturnEvent.create({
        data: {
          returnId: prepared.returnId,
          eventType: "RETURN_ACCESS_OTP_DELIVERY_FAILED",
          metadata: {
            challengeId: prepared.challengeId,
            failureCode: error?.code || error?.name || "DELIVERY_FAILED",
          },
        },
      });
    });

    fail(
      "OTP_DELIVERY_FAILED",
      "The verification email could not be delivered. Please try again.",
      502
    );
  }

  return {
    challengeId: prepared.challengeId,
    expiresAt: prepared.expiresAt,
    verificationMethod: "EMAIL_OTP",
    message: "A verification code has been sent to the original recipient email.",
  };
}

export async function verifyDocumentGovernanceReturnOtp({
  token,
  challengeId,
  otp,
  prismaClient = prisma,
  pepper: pepperValue,
  now = new Date(),
}) {
  validateLinkToken(token);

  if (
    typeof challengeId !== "string" ||
    !challengeId ||
    typeof otp !== "string" ||
    !/^\d{6}$/.test(otp)
  ) {
    fail("INVALID_OTP_INPUT", "A challenge ID and six-digit code are required.");
  }

  const pepper = requiredPepper(pepperValue);
  const linkTokenHash = sha256(token);

  const outcome = await serializable(prismaClient, async (tx) => {
    const documentReturn = await tx.documentGovernanceReturn.findUnique({
      where: { linkTokenHash },
      include: {
        workflow: { include: { createdBy: true } },
        sourceVersion: true,
      },
    });

    assertReturnEligible(documentReturn, now);

    const challenge = await tx.documentGovernanceReturnChallenge.findFirst({
      where: {
        id: challengeId,
        returnId: documentReturn.id,
        status: "PENDING",
        expiresAt: { gt: now },
      },
    });

    if (!challenge) {
      fail("OTP_CHALLENGE_UNAVAILABLE", "The verification challenge is unavailable or expired.", 410);
    }

    const expectedDigest = otpDigest(pepper, {
      returnId: documentReturn.id,
      challengeId,
      recipientEmail: documentReturn.recipientEmail,
      otp,
    });

    if (!safeEqualHex(challenge.codeDigest, expectedDigest)) {
      const nextAttempts = challenge.attemptCount + 1;
      const locked = nextAttempts >= challenge.maxAttempts;

      const updated = await tx.documentGovernanceReturnChallenge.updateMany({
        where: {
          id: challenge.id,
          returnId: documentReturn.id,
          status: "PENDING",
          attemptCount: challenge.attemptCount,
        },
        data: {
          attemptCount: { increment: 1 },
          ...(locked ? { status: "LOCKED" } : {}),
        },
      });

      if (updated.count !== 1) {
        fail("OTP_CHALLENGE_UNAVAILABLE", "The verification challenge is unavailable.", 409);
      }

      await tx.documentGovernanceReturnEvent.create({
        data: {
          returnId: documentReturn.id,
          eventType: locked
            ? "RETURN_ACCESS_OTP_LOCKED"
            : "RETURN_ACCESS_OTP_FAILED",
          metadata: { challengeId, attemptCount: nextAttempts },
        },
      });

      return { verified: false, locked };
    }

    const downloadToken = randomBytes(32).toString("base64url");
    const accessExpiresAt = new Date(now.getTime() + DOWNLOAD_LIFETIME_MS);

    const updated = await tx.documentGovernanceReturnChallenge.updateMany({
      where: {
        id: challenge.id,
        returnId: documentReturn.id,
        status: "PENDING",
        expiresAt: { gt: now },
      },
      data: {
        status: "VERIFIED",
        verifiedAt: now,
        accessTokenHash: sha256(downloadToken),
        accessExpiresAt,
      },
    });

    if (updated.count !== 1) {
      fail("OTP_CHALLENGE_UNAVAILABLE", "The verification challenge is unavailable.", 409);
    }

    await tx.documentGovernanceReturnEvent.create({
      data: {
        returnId: documentReturn.id,
        eventType: "RETURN_ACCESS_OTP_VERIFIED",
        metadata: {
          challengeId,
          accessExpiresAt: accessExpiresAt.toISOString(),
        },
      },
    });

    return { verified: true, downloadToken, accessExpiresAt };
  });

  if (!outcome.verified) {
    fail(
      outcome.locked ? "OTP_ATTEMPTS_EXCEEDED" : "OTP_INVALID",
      outcome.locked
        ? "Too many incorrect verification attempts. Request a new code."
        : "The verification code is incorrect.",
      outcome.locked ? 429 : 401
    );
  }

  return {
    verified: true,
    downloadToken: outcome.downloadToken,
    accessExpiresAt: outcome.accessExpiresAt,
  };
}

export async function prepareDocumentGovernanceReturnDownload({
  downloadToken,
  prismaClient = prisma,
  storageClient = { downloadStoredObjectToFile },
  tempDirectory = os.tmpdir(),
  now = new Date(),
}) {
  validateAccessToken(downloadToken);

  if (
    !storageClient ||
    typeof storageClient.downloadStoredObjectToFile !== "function"
  ) {
    fail("STORAGE_CONFIGURATION_ERROR", "Document download is unavailable.", 503);
  }

  const accessTokenHash = sha256(downloadToken);

  const challenge = await prismaClient.documentGovernanceReturnChallenge.findFirst({
    where: {
      accessTokenHash,
      status: "VERIFIED",
      accessExpiresAt: { gt: now },
      downloadedAt: null,
    },
    include: {
      documentReturn: {
        include: {
          workflow: { include: { createdBy: true } },
          sourceVersion: true,
        },
      },
    },
  });

  if (!challenge) {
    fail(
      "DOWNLOAD_AUTHORIZATION_UNAVAILABLE",
      "The download authorisation is invalid, expired or already used.",
      410
    );
  }

  const documentReturn = challenge.documentReturn;
  assertReturnEligible(documentReturn, now);

  const source = documentReturn.sourceVersion;
  const temporaryFolder = await mkdtemp(
    path.join(tempDirectory, "document-governance-return-")
  );
  const filePath = path.join(temporaryFolder, "original-submission.pdf");

  let consumed = false;

  try {
    await storageClient.downloadStoredObjectToFile({
      key: source.storageKey,
      filePath,
    });

    const actualSha256 = await calculateFileSha256(filePath);

    if (
      actualSha256 !== source.sha256 ||
      !(await hasPdfHeader(filePath))
    ) {
      fail(
        "RETURN_DOCUMENT_INTEGRITY_FAILED",
        "The original submitted document failed integrity verification.",
        409
      );
    }

    const { stat } = await import("node:fs/promises");
    const fileInfo = await stat(filePath);

    if (fileInfo.size !== Number(source.sizeBytes)) {
      fail(
        "RETURN_DOCUMENT_SIZE_MISMATCH",
        "The original submitted document failed integrity verification.",
        409
      );
    }

    const result = await serializable(prismaClient, async (tx) => {
      const currentReturn = await tx.documentGovernanceReturn.findUnique({
        where: { id: documentReturn.id },
        include: {
          workflow: { include: { createdBy: true } },
          sourceVersion: true,
        },
      });

      assertReturnEligible(currentReturn, now);

      const updated = await tx.documentGovernanceReturnChallenge.updateMany({
        where: {
          id: challenge.id,
          returnId: documentReturn.id,
          accessTokenHash,
          status: "VERIFIED",
          accessExpiresAt: { gt: now },
          downloadedAt: null,
        },
        data: {
          downloadedAt: now,
          accessTokenHash: null,
          accessExpiresAt: null,
        },
      });

      if (updated.count !== 1) {
        fail(
          "DOWNLOAD_AUTHORIZATION_ALREADY_USED",
          "The download authorisation has already been used.",
          410
        );
      }

      const returnUpdate = await tx.documentGovernanceReturn.updateMany({
        where: {
          id: documentReturn.id,
          status: "SENT",
          downloadedAt: null,
        },
        data: {
          status: "DOWNLOADED",
          downloadedAt: now,
        },
      });

      if (returnUpdate.count !== 1) {
        fail("RETURN_ALREADY_DOWNLOADED", "This document return is no longer available.", 410);
      }

      await tx.documentGovernanceReturnEvent.create({
        data: {
          returnId: documentReturn.id,
          eventType: "RETURN_DOWNLOAD_AUTHORISED",
          metadata: {
            challengeId: challenge.id,
            sourceVersionId: source.id,
            sourceSha256: source.sha256,
          },
        },
      });

      return true;
    });

    consumed = result;

    return {
      returnId: documentReturn.id,
      reference: documentReturn.workflow.reference,
      filename: source.filename,
      filePath,
      sizeBytes: fileInfo.size,
      cleanup: () =>
        rm(temporaryFolder, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(temporaryFolder, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

export async function recordDocumentGovernanceReturnDownloadEvent({
  returnId,
  eventType,
  ipAddress = null,
  userAgent = null,
  prismaClient = prisma,
}) {
  const allowedEvents = new Set([
    "RETURN_DOWNLOAD_COMPLETED",
    "RETURN_DOWNLOAD_FAILED",
  ]);

  if (!allowedEvents.has(eventType)) {
    fail("INVALID_DOWNLOAD_EVENT", "The download event is invalid.");
  }

  return prismaClient.documentGovernanceReturnEvent.create({
    data: {
      returnId,
      eventType,
      ipAddress:
        typeof ipAddress === "string" ? ipAddress.slice(0, 100) : null,
      userAgent:
        typeof userAgent === "string" ? userAgent.slice(0, 500) : null,
    },
  });
}

