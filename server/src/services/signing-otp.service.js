import {
  createHash,
  createHmac,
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

function serviceError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

async function runSerializableTransaction(prismaClient, callback, options) {
  const transactionOptions = options ?? {
    isolationLevel: "Serializable",
  };
  const maxRetries = 3;

  for (let attempt = 0; ; attempt += 1) {
    try {
      return await prismaClient.$transaction(callback, transactionOptions);
    } catch (error) {
      if (error?.code !== "P2034" || attempt >= maxRetries) {
        throw error;
      }

      await new Promise((resolve) =>
        setTimeout(resolve, 20 * (attempt + 1))
      );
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

function invitationTokenHash(token) {
  return createHash("sha256").update(token).digest("hex");
}

function otpDigest({ pepper, participantId, challengeId, otp }) {
  return createHmac("sha256", pepper)
    .update(`${participantId}:${challengeId}:${otp}`, "utf8")
    .digest();
}

function safeEqualHex(expectedHex, suppliedDigest) {
  const expected = Buffer.from(expectedHex, "hex");

  return (
    expected.length === suppliedDigest.length &&
    timingSafeEqual(expected, suppliedDigest)
  );
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function otpEmail({ participant, envelope, otp }) {
  const safeName = escapeHtml(participant.name);
  const safeTitle = escapeHtml(envelope.title);

  return {
    subject: `Your verification code for ${envelope.title}`,
    text: [
      `Hello ${participant.name},`,
      "",
      `Your email verification code for "${envelope.title}" is: ${otp}`,
      "",
      "This code expires in 15 minutes and can only be used once.",
      "DiraFlow will never ask you to share this code with another person.",
      "",
      "If you did not request this code, you can ignore this email.",
    ].join("\n"),
    html: [
      `<p>Hello ${safeName},</p>`,
      `<p>Your email verification code for <strong>${safeTitle}</strong> is:</p>`,
      `<p style="font-size:28px;font-weight:bold;letter-spacing:6px">${otp}</p>`,
      "<p>This code expires in 15 minutes and can only be used once.</p>",
      "<p>DiraFlow will never ask you to share this code with another person.</p>",
      "<p>If you did not request this code, you can ignore this email.</p>",
    ].join(""),
  };
}

function assertInvitationUsable(invitation, now) {
  if (
    !invitation ||
    invitation.usedAt ||
    invitation.revokedAt ||
    invitation.expiresAt <= now
  ) {
    throw serviceError("This signing invitation is invalid or has expired.", 401);
  }

  const participant = invitation.participant;
  const envelope = participant?.envelope;

  if (
    !participant ||
    !envelope ||
    envelope.status !== "AWAITING_SIGNATURES" ||
    !["INVITED", "AWAITING_SIGNATURE"].includes(participant.status)
  ) {
    throw serviceError("This signing invitation is not ready for verification.", 409);
  }

  const earlierParticipants = envelope.participants.filter(
    (entry) => entry.signingOrder < participant.signingOrder
  );

  if (earlierParticipants.some(
    (entry) => !["SIGNED", "CLOSED"].includes(entry.status)
  )) {
    throw serviceError("The previous signatory must complete signing first.", 409);
  }
}

export async function createSigningEmailOtp({
  invitationToken,
  prismaClient = prisma,
  sendEmail = sendOrganizationEmail,
  pepper = process.env.SIGNING_OTP_PEPPER,
  now = new Date(),
}) {
  if (
    typeof invitationToken !== "string" ||
    invitationToken.length < 32 ||
    invitationToken.length > 256
  ) {
    throw serviceError("A valid signing invitation is required.", 401);
  }

  const secret = requiredPepper(pepper);
  const tokenHash = invitationTokenHash(invitationToken);
  const otp = String(randomInt(100000, 1000000));
  const challengeId = randomUUID();
  const expiresAt = new Date(now.getTime() + OTP_LIFETIME_MS);

  const prepared = await runSerializableTransaction(prismaClient,
    async (tx) => {
      const invitation = await tx.signingInvitation.findUnique({
        where: { tokenHash },
        include: {
          participant: {
            include: {
              envelope: {
                include: {
                  participants: {
                    orderBy: { signingOrder: "asc" },
                  },
                },
              },
            },
          },
        },
      });

      assertInvitationUsable(invitation, now);

      const participant = invitation.participant;

      const recentRequestCount = await tx.identityChallenge.count({
        where: {
          participantId: participant.id,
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

      const envelope = participant.envelope;

      await tx.identityChallenge.updateMany({
        where: {
          participantId: participant.id,
          status: "PENDING",
        },
        data: { status: "CANCELLED" },
      });

      const challengeHash = otpDigest({
        pepper: secret,
        participantId: participant.id,
        challengeId,
        otp,
      }).toString("hex");

      await tx.identityChallenge.create({
        data: {
          id: challengeId,
          participantId: participant.id,
          challengeHash,
          status: "PENDING",
          verificationMethod: "EMAIL_OTP",
          attemptCount: 0,
          maxAttempts: OTP_MAX_ATTEMPTS,
          expiresAt,
        },
      });

      await tx.signingWorkflowEvent.create({
        data: {
          envelopeId: envelope.id,
          eventType: "IDENTITY_OTP_CREATED",
          metadata: {
            participantId: participant.id,
            challengeId,
            verificationMethod: "EMAIL_OTP",
            expiresAt: expiresAt.toISOString(),
          },
        },
      });

      return {
        organizationId: envelope.organizationId,
        participant: {
          id: participant.id,
          name: participant.name,
          email: participant.email,
        },
        envelope: {
          id: envelope.id,
          title: envelope.title,
        },
      };
    },
    { isolationLevel: "Serializable" }
  );

  try {
    const email = otpEmail({
      participant: prepared.participant,
      envelope: prepared.envelope,
      otp,
    });

    await sendEmail({
      organizationId: prepared.organizationId,
      to: prepared.participant.email,
      subject: email.subject,
      text: email.text,
      html: email.html,
    });
  } catch {
    try {
      await prismaClient.$transaction(async (tx) => {
        await tx.identityChallenge.updateMany({
          where: {
            id: challengeId,
            status: "PENDING",
          },
          data: { status: "CANCELLED" },
        });

        await tx.signingWorkflowEvent.create({
          data: {
            envelopeId: prepared.envelope.id,
            eventType: "IDENTITY_OTP_EMAIL_FAILED",
            metadata: {
              participantId: prepared.participant.id,
              challengeId,
              verificationMethod: "EMAIL_OTP",
            },
          },
        });
      });
    } catch {
      // Do not expose internal database or email-provider details.
    }

    throw serviceError(
      "The verification email could not be sent. Request a new code.",
      502
    );
  }

  return {
    challengeId,
    expiresAt,
    verificationMethod: "EMAIL_OTP",
    message: "A verification code has been sent to the invited email address.",
  };
}

export async function verifySigningEmailOtp({
  invitationToken,
  challengeId,
  otp,
  prismaClient = prisma,
  pepper = process.env.SIGNING_OTP_PEPPER,
  now = new Date(),
}) {
  if (
    typeof invitationToken !== "string" ||
    invitationToken.length < 32 ||
    invitationToken.length > 256 ||
    typeof challengeId !== "string" ||
    !/^[0-9a-f-]{36}$/i.test(challengeId) ||
    typeof otp !== "string" ||
    !/^\d{6}$/.test(otp)
  ) {
    throw serviceError("The verification details are invalid.");
  }

  const secret = requiredPepper(pepper);
  const tokenHash = invitationTokenHash(invitationToken);

  const result = await runSerializableTransaction(prismaClient,
    async (tx) => {
      const invitation = await tx.signingInvitation.findUnique({
        where: { tokenHash },
        include: {
          participant: {
            include: {
              envelope: {
                include: {
                  participants: {
                    orderBy: { signingOrder: "asc" },
                  },
                },
              },
            },
          },
        },
      });

      assertInvitationUsable(invitation, now);

      const participant = invitation.participant;

      const challenge = await tx.identityChallenge.findFirst({
        where: {
          id: challengeId,
          participantId: participant.id,
        },
      });

      if (!challenge || challenge.status !== "PENDING") {
        return { error: "The verification code is invalid or no longer active.", statusCode: 409 };
      }

      if (challenge.expiresAt <= now) {
        await tx.identityChallenge.updateMany({
          where: { id: challenge.id, status: "PENDING" },
          data: { status: "EXPIRED" },
        });

        await tx.signingWorkflowEvent.create({
          data: {
            envelopeId: participant.envelope.id,
            eventType: "IDENTITY_OTP_EXPIRED",
            metadata: {
              participantId: participant.id,
              challengeId: challenge.id,
            },
          },
        });

        return { error: "The verification code has expired. Request a new code.", statusCode: 410 };
      }

      if (challenge.attemptCount >= challenge.maxAttempts) {
        await tx.identityChallenge.updateMany({
          where: { id: challenge.id, status: "PENDING" },
          data: { status: "LOCKED" },
        });

        return { error: "The verification code is locked. Request a new code.", statusCode: 429 };
      }

      const suppliedDigest = otpDigest({
        pepper: secret,
        participantId: participant.id,
        challengeId: challenge.id,
        otp,
      });

      const valid = safeEqualHex(challenge.challengeHash, suppliedDigest);

      if (!valid) {
        const nextAttemptCount = challenge.attemptCount + 1;
        const locked = nextAttemptCount >= challenge.maxAttempts;

        const update = await tx.identityChallenge.updateMany({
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
          return {
            error: "The verification attempt could not be processed. Please try again.",
            statusCode: 409,
          };
        }

        if (locked) {
          await tx.signingWorkflowEvent.create({
            data: {
              envelopeId: participant.envelope.id,
              eventType: "IDENTITY_OTP_LOCKED",
              metadata: {
                participantId: participant.id,
                challengeId: challenge.id,
                attemptCount: nextAttemptCount,
              },
            },
          });
        }

        return {
          error: locked
            ? "The verification code is locked. Request a new code."
            : "The verification code is incorrect.",
          statusCode: locked ? 429 : 400,
        };
      }

      const challengeUpdate = await tx.identityChallenge.updateMany({
        where: {
          id: challenge.id,
          status: "PENDING",
          attemptCount: challenge.attemptCount,
          expiresAt: { gt: now },
        },
        data: {
          status: "VERIFIED",
          verifiedAt: now,
        },
      });

      if (challengeUpdate.count !== 1) {
        return {
          error: "The verification code is no longer active. Request a new code.",
          statusCode: 409,
        };
      }

      const participantUpdate = await tx.signingParticipant.updateMany({
        where: {
          id: participant.id,
          status: { in: ["INVITED", "AWAITING_SIGNATURE"] },
        },
        data: {
          status: "IDENTITY_VERIFIED",
          identityVerifiedAt: now,
        },
      });

      if (participantUpdate.count !== 1) {
        throw serviceError("The signing participant could not be updated.", 409);
      }

      await tx.signingWorkflowEvent.create({
        data: {
          envelopeId: participant.envelope.id,
          eventType: "IDENTITY_EMAIL_VERIFIED",
          metadata: {
            participantId: participant.id,
            challengeId: challenge.id,
            verificationMethod: "EMAIL_OTP",
            verifiedAt: now.toISOString(),
          },
        },
      });

      return {
        verified: true,
        participantId: participant.id,
        envelopeId: participant.envelope.id,
        verificationMethod: "EMAIL_OTP",
        verifiedAt: now,
      };
    },
    { isolationLevel: "Serializable" }
  );

  if (result.error) {
    throw serviceError(result.error, result.statusCode);
  }

  return result;
}
