import { createHash, createHmac, randomBytes } from "node:crypto";
import { prisma } from "../lib/prisma.js";
import { hashPassword } from "./auth.service.js";
import { sendOrganizationEmail } from "./organization-email.service.js";

const RESET_LIFETIME_MS = 15 * 60 * 1000;
const EMAIL_LIMIT_PER_HOUR = 3;
const IP_LIMIT_PER_HOUR = 10;
const ORGANIZATION_SLUG = "diraflow-mediaai";

function resetPepper() {
  const value = process.env.PASSWORD_RESET_PEPPER;
  if (!value || value.length < 32) {
    throw new Error("PASSWORD_RESET_PEPPER must be configured with at least 32 characters.");
  }
  return value;
}

function keyedHash(value) {
  return createHmac("sha256", resetPepper())
    .update(String(value))
    .digest("hex");
}

function tokenHash(token) {
  return createHash("sha256").update(token).digest("hex");
}

function buildResetUrl(token, publicBaseUrl) {
  if (!publicBaseUrl) {
    throw new Error("The password-reset public URL is not configured.");
  }

  let url;
  try {
    url = new URL(publicBaseUrl);
  } catch {
    throw new Error("The password-reset public URL is invalid.");
  }

  if (
    url.protocol !== "https:" &&
    url.hostname !== "localhost" &&
    url.hostname !== "127.0.0.1"
  ) {
    throw new Error("The password-reset URL must use HTTPS.");
  }

  url.pathname = `${url.pathname.replace(/\/+$/, "")}/reset-password`;
  url.search = "";
  url.searchParams.set("token", token);
  return url.toString();
}

function isSerializationConflict(error) {
  return error?.code === "P2034";
}

async function createResetRecordWithRetry({
  prismaClient,
  normalizedEmail,
  emailHash,
  ipHash,
  now,
  token,
}) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await prismaClient.$transaction(async (tx) => {
        const windowStart = new Date(now.getTime() - 60 * 60 * 1000);

        const [emailCount, ipCount, user] = await Promise.all([
          tx.passwordResetRequest.count({
            where: { emailHash, createdAt: { gte: windowStart } },
          }),
          tx.passwordResetRequest.count({
            where: { ipHash, createdAt: { gte: windowStart } },
          }),
          tx.user.findUnique({
            where: { email: normalizedEmail },
            select: { id: true, isActive: true },
          }),
        ]);

        if (
          emailCount >= EMAIL_LIMIT_PER_HOUR ||
          ipCount >= IP_LIMIT_PER_HOUR
        ) {
          return { limited: true, shouldSend: false };
        }

        const shouldSend = Boolean(user?.isActive && token);

        await tx.passwordResetRequest.create({
          data: {
            userId: shouldSend ? user.id : null,
            emailHash,
            ipHash,
            tokenHash: shouldSend ? tokenHash(token) : null,
            expiresAt: shouldSend
              ? new Date(now.getTime() + RESET_LIFETIME_MS)
              : null,
          },
        });

        return {
          limited: false,
          shouldSend,
          userId: shouldSend ? user.id : null,
        };
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      if (!isSerializationConflict(error) || attempt === 2) {
        throw error;
      }
    }
  }

  throw new Error("Unable to create password-reset request.");
}

export async function requestPasswordReset({
  email,
  ipAddress,
  prismaClient = prisma,
  sendEmail = sendOrganizationEmail,
  publicBaseUrl =
    process.env.ORGANIZATION_INVITATION_PUBLIC_URL ||
    process.env.SIGNING_PUBLIC_URL,
  now = new Date(),
}) {
  const normalizedEmail = String(email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    throw new Error("A valid email address is required.");
  }

  const emailHash = keyedHash(`email:${normalizedEmail}`);
  const ipHash = keyedHash(`ip:${String(ipAddress || "unknown")}`);

  const token = randomBytes(32).toString("base64url");

  const prepared = await createResetRecordWithRetry({
    prismaClient,
    normalizedEmail,
    emailHash,
    ipHash,
    now,
    token,
  });

  if (!prepared.shouldSend || prepared.limited) {
    return { accepted: true };
  }

  try {
    const resetUrl = buildResetUrl(token, publicBaseUrl);

    const organization = await prismaClient.organization.findUnique({
      where: { slug: ORGANIZATION_SLUG },
      select: { id: true, isActive: true },
    });

    if (!organization?.isActive) {
      throw new Error("The DiraFlow email organisation is unavailable.");
    }

    const text = [
      "A request was made to reset your DiraFlow password.",
      "",
      `Reset your password using this link: ${resetUrl}`,
      "",
      "This link expires in 15 minutes and can only be used once.",
      "If you did not request this reset, you can ignore this email.",
    ].join("\n");

    const html = [
      "<p>A request was made to reset your DiraFlow password.</p>",
      `<p><a href="${resetUrl}">Reset your DiraFlow password</a></p>`,
      "<p>This link expires in 15 minutes and can only be used once.</p>",
      "<p>If you did not request this reset, you can ignore this email.</p>",
    ].join("");

    await sendEmail({
      organizationId: organization.id,
      to: normalizedEmail,
      subject: "Reset your DiraFlow password",
      text,
      html,
      prismaClient,
    });
  } catch (error) {
    await prismaClient.passwordResetRequest.updateMany({
      where: {
        tokenHash: tokenHash(token),
        usedAt: null,
      },
      data: {
        usedAt: now,
        tokenHash: null,
      },
    }).catch((cleanupError) => {
      console.error(
        "Failed to invalidate undelivered password-reset token:",
        cleanupError?.message || "Unknown error"
      );
    });

    console.error(
      "Password-reset email delivery failed:",
      error?.message || "Unknown error"
    );
  }

  return { accepted: true };
}

export async function confirmPasswordReset({
  token,
  password,
  prismaClient = prisma,
  now = new Date(),
}) {
  if (typeof token !== "string" || token.length < 20 || token.length > 200) {
    return { reset: false };
  }

  if (
    typeof password !== "string" ||
    password.length < 8 ||
    Buffer.byteLength(password, "utf8") > 72
  ) {
    throw new Error("Password must be at least 8 characters and no more than 72 UTF-8 bytes.");
  }

  const hashedToken = tokenHash(token);
  const request = await prismaClient.passwordResetRequest.findFirst({
    where: {
      tokenHash: hashedToken,
      usedAt: null,
      expiresAt: { gt: now },
      user: { isActive: true },
    },
    select: { id: true, userId: true },
  });

  if (!request?.userId) {
    return { reset: false };
  }

  const passwordHash = await hashPassword(password);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await prismaClient.$transaction(async (tx) => {
        const consumed = await tx.passwordResetRequest.updateMany({
          where: {
            id: request.id,
            tokenHash: hashedToken,
            usedAt: null,
            expiresAt: { gt: now },
          },
          data: { usedAt: now, tokenHash: null },
        });

        if (consumed.count !== 1) {
          return { reset: false };
        }

        await tx.user.update({
          where: { id: request.userId },
          data: { passwordHash },
        });

        await tx.passwordResetRequest.updateMany({
          where: {
            userId: request.userId,
            usedAt: null,
          },
          data: { usedAt: now, tokenHash: null },
        });

        return { reset: true };
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      if (!isSerializationConflict(error) || attempt === 2) {
        throw error;
      }
    }
  }

  throw new Error("Unable to complete password reset.");
}