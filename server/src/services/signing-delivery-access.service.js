import {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";

import { prisma } from "../lib/prisma.js";
import { sendOrganizationEmail } from "./organization-email.service.js";

const OTP_LIFETIME_MS = 15 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_REQUEST_WINDOW_MS = 60 * 60 * 1000;
const OTP_MAX_REQUESTS_PER_WINDOW = 3;
const DOWNLOAD_ACCESS_LIFETIME_MS = 15 * 60 * 1000;

function serviceError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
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
    }
  }
}

function requiredPepper(value = process.env.SIGNING_OTP_PEPPER) {
  if (!value || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw serviceError("Email verification is not configured.", 503);
  }

  const decoded = Buffer.from(value, "base64");

  if (decoded.length !== 32 || decoded.toString("base64") !== value) {
    throw serviceError("Email verification is not configured.", 503);
  }

  return decoded;
}

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function codeDigest({ pepper, deliveryId, challengeId, otp }) {
  return createHmac("sha256", pepper)
    .update(`${deliveryId}:${challengeId}:${otp}`, "utf8")
    .digest("hex");
}

function safeEqualHex(expectedHex, suppliedHex) {
  if (
    typeof expectedHex !== "string" ||
    !/^[a-f0-9]{64}$/i.test(expectedHex) ||
    typeof suppliedHex !== "string" ||
    !/^[a-f0-9]{64}$/i.test(suppliedHex)
  ) {
    return false;
  }

  const expected = Buffer.from(expectedHex, "hex");
  const supplied = Buffer.from(suppliedHex, "hex");

  return expected.length === supplied.length &&
    timingSafeEqual(expected, supplied);
}

function validDelivery(delivery, now) {
  return Boolean(
    delivery &&
    delivery.purpose === "FINAL_DISTRIBUTION" &&
    ["SENT", "DELIVERED"].includes(delivery.status) &&
    delivery.accessLinkTokenHash &&
    delivery.accessLinkExpiresAt &&
    delivery.accessLinkExpiresAt > now &&
    delivery.envelope?.status === "SIGNED" &&
    delivery.envelope?.finalStorageKey &&
    /^[a-f0-9]{64}$/i.test(delivery.envelope?.finalSha256 || "")
  );
}

function accessEmail({ title, otp }) {
  const safeTitle = String(title || "completed agreement")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

  return {
    subject: "Your DiraFlow document download verification code",
    text: [
      "A request was made to access a completed, signed agreement sent to this email address.",
      "",
      `Your six-digit verification code for "${title}" is: ${otp}`,
      "",
      "This code expires in 15 minutes and can only be used once.",
      "After successful verification, the download authorisation expires in 15 minutes.",
      "Do not share this code with anyone.",
      "",
      "If you did not request this code, you can ignore this email.",
    ].join("\n"),
    html: [
      "<p>A request was made to access a completed, signed agreement sent to this email address.</p>",
      `<p>Your verification code for <strong>${safeTitle}</strong> is:</p>`,
      `<p style="font-size:28px;font-weight:bold;letter-spacing:6px">${otp}</p>`,
      "<p>This code expires in 15 minutes and can only be used once.</p>",
      "<p>After successful verification, the download authorisation expires in 15 minutes.</p>",
      "<p>Do not share this code with anyone.</p>",
      "<p>If you did not request this code, you can ignore this email.</p>",
    ].join(""),
  };
}

async function recordAccessEvent(tx, {
  deliveryId,
  eventType,
  metadata = undefined,
  ipAddress = null,
  userAgent = null,
}) {
  await tx.documentDeliveryAccessEvent.create({
    data: {
      deliveryId,
      eventType,
      ...(metadata ? { metadata } : {}),
      ipAddress,
      userAgent,
    },
  });
}

export async function requestSigningDeliveryAccessOtp({
  deliveryId,
  accessToken,
  prismaClient = prisma,
  sendEmail = sendOrganizationEmail,
  pepper = process.env.SIGNING_OTP_PEPPER,
  now = new Date(),
  ipAddress = null,
  userAgent = null,
}) {
  if (
    typeof deliveryId !== "string" ||
    deliveryId.length < 1 ||
    deliveryId.length > 128 ||
    typeof accessToken !== "string" ||
    accessToken.length < 32 ||
    accessToken.length > 256
  ) {
    throw serviceError("A valid document access link is required.", 400);
  }

  const secret = requiredPepper(pepper);
  const linkHash = sha256(accessToken);
  const challengeId = randomUUID();
  const otp = String(randomInt(100000, 1000000));
  const expiresAt = new Date(now.getTime() + OTP_LIFETIME_MS);

  const prepared = await runSerializableTransaction(
    prismaClient,
    async (tx) => {
      const delivery = await tx.documentDelivery.findUnique({
        where: { id: deliveryId },
        include: { envelope: true },
      });

      if (
        !validDelivery(delivery, now) ||
        !safeEqualHex(delivery.accessLinkTokenHash, linkHash)
      ) {
        throw serviceError("This document access link is invalid or has expired.", 401);
      }

      const recentRequestCount = await tx.documentDeliveryAccessChallenge.count({
        where: {
          deliveryId,
          createdAt: {
            gte: new Date(now.getTime() - OTP_REQUEST_WINDOW_MS),
          },
        },
      });

      if (recentRequestCount >= OTP_MAX_REQUESTS_PER_WINDOW) {
        throw serviceError(
          "Too many verification code requests. Try again later.",
          429
        );
      }

      await tx.documentDeliveryAccessChallenge.updateMany({
        where: {
          deliveryId,
          status: { in: ["PENDING", "VERIFIED"] },
        },
        data: {
          status: "CANCELLED",
          accessTokenHash: null,
          accessExpiresAt: null,
        },
      });

      await tx.documentDeliveryAccessChallenge.create({
        data: {
          id: challengeId,
          deliveryId,
          recipientEmail: delivery.recipientEmail,
          codeDigest: codeDigest({
            pepper: secret,
            deliveryId,
            challengeId,
            otp,
          }),
          status: "PENDING",
          attemptCount: 0,
          maxAttempts: OTP_MAX_ATTEMPTS,
          expiresAt,
        },
      });

      await recordAccessEvent(tx, {
        deliveryId,
        eventType: "ACCESS_OTP_REQUESTED",
        metadata: { challengeId },
        ipAddress,
        userAgent,
      });

      return {
        organizationId: delivery.envelope.organizationId,
        title: delivery.envelope.title,
        recipientEmail: delivery.recipientEmail,
      };
    }
  );

  try {
    const email = accessEmail({
      title: prepared.title,
      otp,
    });

    await sendEmail({
      organizationId: prepared.organizationId,
      to: prepared.recipientEmail,
      subject: email.subject,
      text: email.text,
      html: email.html,
    });
  } catch {
    try {
      await runSerializableTransaction(prismaClient, async (tx) => {
        await tx.documentDeliveryAccessChallenge.updateMany({
          where: {
            id: challengeId,
            status: "PENDING",
          },
          data: { status: "CANCELLED" },
        });

        await recordAccessEvent(tx, {
          deliveryId,
          eventType: "ACCESS_OTP_EMAIL_FAILED",
          metadata: { challengeId },
          ipAddress,
          userAgent,
        });
      });
    } catch {
      // Keep provider and database details out of the public response.
    }

    throw serviceError(
      "The verification email could not be sent. Request a new code.",
      502
    );
  }

  return {
    challengeId,
    expiresAt,
    message: "A verification code has been sent to the recipient email address.",
  };
}

export async function verifySigningDeliveryAccessOtp({
  deliveryId,
  accessToken,
  challengeId,
  otp,
  prismaClient = prisma,
  pepper = process.env.SIGNING_OTP_PEPPER,
  now = new Date(),
  ipAddress = null,
  userAgent = null,
}) {
  if (
    typeof deliveryId !== "string" ||
    deliveryId.length < 1 ||
    deliveryId.length > 128 ||
    typeof accessToken !== "string" ||
    accessToken.length < 32 ||
    accessToken.length > 256 ||
    typeof challengeId !== "string" ||
    !/^[0-9a-f-]{36}$/i.test(challengeId) ||
    typeof otp !== "string" ||
    !/^\d{6}$/.test(otp)
  ) {
    throw serviceError("The document link, challenge and six-digit code are required.", 400);
  }

  const secret = requiredPepper(pepper);
  const linkHash = sha256(accessToken);
  const suppliedDigest = codeDigest({
    pepper: secret,
    deliveryId,
    challengeId,
    otp,
  });

  const result = await runSerializableTransaction(
    prismaClient,
    async (tx) => {
      const delivery = await tx.documentDelivery.findUnique({
        where: { id: deliveryId },
        include: { envelope: true },
      });

      if (
        !validDelivery(delivery, now) ||
        !safeEqualHex(delivery.accessLinkTokenHash, linkHash)
      ) {
        return {
          error: "This document access link is invalid or has expired.",
          statusCode: 401,
        };
      }

      const challenge = await tx.documentDeliveryAccessChallenge.findFirst({
        where: {
          id: challengeId,
          deliveryId,
          status: "PENDING",
        },
      });

      if (!challenge) {
        return {
          error: "The verification code is invalid, expired or already used.",
          statusCode: 401,
        };
      }

      if (challenge.expiresAt <= now) {
        await tx.documentDeliveryAccessChallenge.updateMany({
          where: { id: challenge.id, status: "PENDING" },
          data: { status: "EXPIRED" },
        });

        await recordAccessEvent(tx, {
          deliveryId,
          eventType: "ACCESS_OTP_EXPIRED",
          metadata: { challengeId },
          ipAddress,
          userAgent,
        });

        return {
          error: "The verification code has expired. Request a new code.",
          statusCode: 401,
        };
      }

      if (challenge.attemptCount >= challenge.maxAttempts) {
        await tx.documentDeliveryAccessChallenge.updateMany({
          where: { id: challenge.id, status: "PENDING" },
          data: { status: "LOCKED" },
        });

        return {
          error: "The verification code is locked. Request a new code.",
          statusCode: 429,
        };
      }

      if (!safeEqualHex(challenge.codeDigest, suppliedDigest)) {
        const nextAttemptCount = challenge.attemptCount + 1;
        const locked = nextAttemptCount >= challenge.maxAttempts;

        const update = await tx.documentDeliveryAccessChallenge.updateMany({
          where: {
            id: challenge.id,
            status: "PENDING",
            attemptCount: challenge.attemptCount,
          },
          data: {
            attemptCount: { increment: 1 },
            ...(locked ? { status: "LOCKED" } : {}),
          },
        });

        if (update.count !== 1) {
          throw serviceError("The verification attempt could not be recorded. Try again.", 409);
        }

        await recordAccessEvent(tx, {
          deliveryId,
          eventType: locked ? "ACCESS_OTP_LOCKED" : "ACCESS_OTP_FAILED",
          metadata: {
            challengeId,
            attemptCount: nextAttemptCount,
          },
          ipAddress,
          userAgent,
        });

        return {
          error: locked
            ? "The verification code is locked. Request a new code."
            : "The verification code is incorrect.",
          statusCode: locked ? 429 : 401,
        };
      }

      const downloadToken = randomBytes(32).toString("base64url");
      const downloadTokenHash = sha256(downloadToken);
      const accessExpiresAt = new Date(
        now.getTime() + DOWNLOAD_ACCESS_LIFETIME_MS
      );

      const update = await tx.documentDeliveryAccessChallenge.updateMany({
        where: {
          id: challenge.id,
          status: "PENDING",
          attemptCount: challenge.attemptCount,
          expiresAt: { gt: now },
        },
        data: {
          status: "VERIFIED",
          verifiedAt: now,
          accessTokenHash: downloadTokenHash,
          accessExpiresAt,
        },
      });

      if (update.count !== 1) {
        throw serviceError("The verification code could not be confirmed. Request a new code.", 409);
      }

      await recordAccessEvent(tx, {
        deliveryId,
        eventType: "ACCESS_OTP_VERIFIED",
        metadata: {
          challengeId,
          downloadAuthorisationExpiresAt: accessExpiresAt.toISOString(),
        },
        ipAddress,
        userAgent,
      });

      return {
        verified: true,
        downloadToken,
        accessExpiresAt,
      };
    }
  );

  if (result.error) {
    throw serviceError(result.error, result.statusCode);
  }

  return {
    verified: true,
    downloadToken: result.downloadToken,
    accessExpiresAt: result.accessExpiresAt,
  };
}