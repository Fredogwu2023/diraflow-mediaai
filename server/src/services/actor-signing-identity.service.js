import {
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

function otpDigest({ pepper, organizationId, envelopeId, participantId, userId, challengeId, otp }) {
  return createHmac("sha256", pepper)
    .update(
      `${organizationId}:${envelopeId}:${participantId}:${userId}:${challengeId}:${otp}`,
      "utf8",
    )
    .digest();
}

function safeEqualHex(expectedHex, suppliedDigest) {
  const expected = Buffer.from(expectedHex, "hex");

  return (
    expected.length === suppliedDigest.length &&
    timingSafeEqual(expected, suppliedDigest)
  );
}

async function runSerializableTransaction(prismaClient, callback) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await prismaClient.$transaction(
        callback,
        { isolationLevel: "Serializable" },
      );
    } catch (error) {
      if (error?.code !== "P2034" || attempt >= 3) {
        throw error;
      }

      await new Promise((resolve) =>
        setTimeout(resolve, 20 * (attempt + 1)),
      );
    }
  }
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function createOtpEmail({ participant, envelope, otp }) {
  const safeName = escapeHtml(participant.name);
  const safeTitle = escapeHtml(envelope.title);

  return {
    subject: `Actor contract identity verification: ${envelope.title}`,
    text: [
      `Hello ${participant.name},`,
      "",
      `Your verification code for "${envelope.title}" is: ${otp}`,
      "",
      "This code expires in 15 minutes and can only be used once.",
      "If you did not request this code, please ignore this email.",
    ].join("\n"),
    html: [
      `<p>Hello ${safeName},</p>`,
      `<p>Your verification code for <strong>${safeTitle}</strong> is:</p>`,
      `<p style="font-size:28px;font-weight:bold;letter-spacing:6px">${otp}</p>`,
      "<p>This code expires in 15 minutes and can only be used once.</p>",
      "<p>If you did not request this code, please ignore this email.</p>",
    ].join(""),
  };
}

async function loadEligibleParticipant(tx, {
  organizationId,
  workspaceId,
  envelopeId,
  participantId,
  userId,
}) {
  const participant = await tx.signingParticipant.findFirst({
    where: {
      id: participantId,
      envelopeId,
      userId,
    },
    include: {
      envelope: {
        include: {
          actor: true,
          participants: {
            orderBy: { signingOrder: "asc" },
          },
        },
      },
    },
  });

  if (!participant) {
    throw serviceError(
      "The signing participant does not belong to the authenticated user.",
      403,
    );
  }

  const envelope = participant.envelope;
  const actor = envelope?.actor;

  if (
    envelope.organizationId !== organizationId ||
    envelope.workspaceId !== workspaceId ||
    !envelope.actorId ||
    !actor ||
    !actor.isActive ||
    actor.id !== envelope.actorId ||
    actor.organizationId !== organizationId ||
    actor.workspaceId !== workspaceId
  ) {
    throw serviceError(
      "The signing envelope is not linked to an active Actor in this organisation and workspace.",
      403,
    );
  }

  if (
    envelope.status !== "AWAITING_SIGNATURES" ||
    !["INVITED", "AWAITING_SIGNATURE"].includes(participant.status)
  ) {
    throw serviceError(
      "This Actor contract is not ready for identity verification.",
      409,
    );
  }

  const earlierParticipants = envelope.participants.filter(
    (entry) => entry.signingOrder < participant.signingOrder,
  );

  if (
    earlierParticipants.some(
      (entry) => !["SIGNED", "CLOSED"].includes(entry.status),
    )
  ) {
    throw serviceError(
      "The previous signatory must complete signing first.",
      409,
    );
  }

  const activeUser = await tx.user.findFirst({
    where: {
      id: userId,
      isActive: true,
      organizationMemberships: {
        some: { organizationId },
      },
      workspaceMemberships: {
        some: { workspaceId },
      },
    },
    select: { id: true },
  });

  if (!activeUser) {
    throw serviceError(
      "The authenticated signer is not an active member of this organisation and workspace.",
      403,
    );
  }

  if (!participant.email || !participant.name) {
    throw serviceError(
      "The signing participant does not have a registered email address.",
      409,
    );
  }

  return { participant, envelope };
}

export async function createActorSigningEmailOtp({
  organizationId,
  workspaceId,
  envelopeId,
  participantId,
  userId,
  prismaClient = prisma,
  sendEmail = sendOrganizationEmail,
  pepper = process.env.SIGNING_OTP_PEPPER,
  now = new Date(),
}) {
  if (
    !organizationId ||
    !workspaceId ||
    !envelopeId ||
    !participantId ||
    !userId
  ) {
    throw serviceError(
      "Organisation, workspace, envelope, participant and authenticated user are required.",
      400,
    );
  }

  const secret = requiredPepper(pepper);
  const challengeId = randomUUID();
  const otp = String(randomInt(100000, 1000000));
  const expiresAt = new Date(now.getTime() + OTP_LIFETIME_MS);

  const prepared = await runSerializableTransaction(
    prismaClient,
    async (tx) => {
      const { participant, envelope } = await loadEligibleParticipant(tx, {
        organizationId,
        workspaceId,
        envelopeId,
        participantId,
        userId,
      });

      const recentRequestCount =
        await tx.actorSigningIdentityChallenge.count({
          where: {
            organizationId,
            participantId,
            userId,
            createdAt: {
              gte: new Date(now.getTime() - OTP_REQUEST_WINDOW_MS),
            },
          },
        });

      if (recentRequestCount >= OTP_MAX_REQUESTS_PER_WINDOW) {
        throw serviceError(
          "Too many verification code requests. Try again later.",
          429,
        );
      }

      await tx.actorSigningIdentityChallenge.updateMany({
        where: {
          organizationId,
          envelopeId,
          participantId,
          userId,
          status: "PENDING",
        },
        data: { status: "CANCELLED" },
      });

      const challengeHash = otpDigest({
        pepper: secret,
        organizationId,
        envelopeId,
        participantId,
        userId,
        challengeId,
        otp,
      }).toString("hex");

      await tx.actorSigningIdentityChallenge.create({
        data: {
          id: challengeId,
          organizationId,
          envelopeId,
          participantId,
          userId,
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
          envelopeId,
          actorId: userId,
          eventType: "ACTOR_IDENTITY_OTP_CREATED",
          metadata: {
            participantId,
            challengeId,
            verificationMethod: "EMAIL_OTP",
            expiresAt: expiresAt.toISOString(),
          },
        },
      });

      return {
        organizationId,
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
  );

  try {
    const email = createOtpEmail({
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
        await tx.actorSigningIdentityChallenge.updateMany({
          where: {
            id: challengeId,
            status: "PENDING",
          },
          data: { status: "CANCELLED" },
        });

        await tx.signingWorkflowEvent.create({
          data: {
            envelopeId,
            actorId: userId,
            eventType: "ACTOR_IDENTITY_OTP_EMAIL_FAILED",
            metadata: {
              participantId,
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
      502,
    );
  }

  return {
    challengeId,
    expiresAt,
    verificationMethod: "EMAIL_OTP",
    message: "A verification code has been sent to the registered participant email address.",
  };
}

export async function verifyActorSigningEmailOtp({
  organizationId,
  workspaceId,
  envelopeId,
  participantId,
  userId,
  challengeId,
  otp,
  prismaClient = prisma,
  pepper = process.env.SIGNING_OTP_PEPPER,
  now = new Date(),
}) {
  if (
    !organizationId ||
    !workspaceId ||
    !envelopeId ||
    !participantId ||
    !userId ||
    typeof challengeId !== "string" ||
    !/^[0-9a-f-]{36}$/i.test(challengeId) ||
    typeof otp !== "string" ||
    !/^\d{6}$/.test(otp)
  ) {
    throw serviceError("The verification details are invalid.", 400);
  }

  const secret = requiredPepper(pepper);

  const result = await runSerializableTransaction(
    prismaClient,
    async (tx) => {
      const { participant, envelope } = await loadEligibleParticipant(tx, {
        organizationId,
        workspaceId,
        envelopeId,
        participantId,
        userId,
      });

      const challenge =
        await tx.actorSigningIdentityChallenge.findFirst({
          where: {
            id: challengeId,
            organizationId,
            envelopeId,
            participantId,
            userId,
          },
        });

      if (!challenge || challenge.status !== "PENDING") {
        return {
          error: "The verification code is invalid or no longer active.",
          statusCode: 409,
        };
      }

      if (challenge.expiresAt <= now) {
        await tx.actorSigningIdentityChallenge.updateMany({
          where: { id: challenge.id, status: "PENDING" },
          data: { status: "EXPIRED" },
        });

        await tx.signingWorkflowEvent.create({
          data: {
            envelopeId,
            actorId: userId,
            eventType: "ACTOR_IDENTITY_OTP_EXPIRED",
            metadata: { participantId, challengeId },
          },
        });

        return {
          error: "The verification code has expired. Request a new code.",
          statusCode: 410,
        };
      }

      if (challenge.attemptCount >= challenge.maxAttempts) {
        await tx.actorSigningIdentityChallenge.updateMany({
          where: { id: challenge.id, status: "PENDING" },
          data: { status: "LOCKED" },
        });

        await tx.signingWorkflowEvent.create({
          data: {
            envelopeId,
            actorId: userId,
            eventType: "ACTOR_IDENTITY_OTP_LOCKED",
            metadata: { participantId, challengeId },
          },
        });

        return {
          error: "The verification code is locked. Request a new code.",
          statusCode: 429,
        };
      }

      const suppliedDigest = otpDigest({
        pepper: secret,
        organizationId,
        envelopeId,
        participantId,
        userId,
        challengeId,
        otp,
      });

      if (!safeEqualHex(challenge.challengeHash, suppliedDigest)) {
        const nextAttemptCount = challenge.attemptCount + 1;
        const locked = nextAttemptCount >= challenge.maxAttempts;

        const update =
          await tx.actorSigningIdentityChallenge.updateMany({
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
            error: "The verification code is no longer active.",
            statusCode: 409,
          };
        }

        await tx.signingWorkflowEvent.create({
          data: {
            envelopeId,
            actorId: userId,
            eventType: locked
              ? "ACTOR_IDENTITY_OTP_LOCKED"
              : "ACTOR_IDENTITY_OTP_FAILED",
            metadata: {
              participantId,
              challengeId,
              attemptCount: nextAttemptCount,
              maxAttempts: challenge.maxAttempts,
            },
          },
        });

        return {
          error: locked
            ? "The verification code is locked. Request a new code."
            : "The verification code is incorrect.",
          statusCode: locked ? 429 : 400,
        };
      }

      const challengeUpdate =
        await tx.actorSigningIdentityChallenge.updateMany({
          where: {
            id: challenge.id,
            status: "PENDING",
            attemptCount: challenge.attemptCount,
          },
          data: {
            status: "VERIFIED",
            verifiedAt: now,
          },
        });

      if (challengeUpdate.count !== 1) {
        return {
          error: "The verification code is no longer active.",
          statusCode: 409,
        };
      }

      const participantUpdate =
        await tx.signingParticipant.updateMany({
          where: {
            id: participantId,
            envelopeId,
            userId,
            status: { in: ["INVITED", "AWAITING_SIGNATURE"] },
          },
          data: {
            status: "IDENTITY_VERIFIED",
            identityVerifiedAt: now,
          },
        });

      if (participantUpdate.count !== 1) {
        throw serviceError(
          "The participant's signing status changed. Request a new verification code.",
          409,
        );
      }

      await tx.signingWorkflowEvent.create({
        data: {
          envelopeId,
          actorId: userId,
          eventType: "ACTOR_IDENTITY_EMAIL_VERIFIED",
          metadata: {
            participantId,
            challengeId,
            verificationMethod: "EMAIL_OTP",
          },
        },
      });

      return {
        verified: true,
        participantId,
        envelopeId,
        verificationMethod: "EMAIL_OTP",
      };
    },
  );

  if (result.error) {
    throw serviceError(result.error, result.statusCode);
  }

  return result;
}