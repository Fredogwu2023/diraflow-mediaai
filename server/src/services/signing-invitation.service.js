import { createHash, randomBytes } from "node:crypto";
import { prisma } from "../lib/prisma.js";
import { sendOrganizationEmail } from "./organization-email.service.js";

const INVITATION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

function serviceError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function buildInvitationUrl(token, publicBaseUrl) {
  if (!publicBaseUrl) {
    throw serviceError("The public signing URL is not configured.", 503);
  }

  let url;

  try {
    url = new URL(publicBaseUrl);
  } catch {
    throw serviceError("The public signing URL is invalid.", 503);
  }

  if (
    url.protocol !== "https:" &&
    url.hostname !== "localhost" &&
    url.hostname !== "127.0.0.1"
  ) {
    throw serviceError("The public signing URL must use HTTPS.", 503);
  }

  url.searchParams.set("sign", token);
  return url.toString();
}

function invitationEmail({ participant, envelope, invitationUrl }) {
  const name = escapeHtml(participant.name);
  const title = escapeHtml(envelope.title);
  const link = escapeHtml(invitationUrl);

  return {
    subject: `Signature requested: ${envelope.title}`,
    text: [
      `Hello ${participant.name},`,
      "",
      `You have been invited to review and sign: ${envelope.title}`,
      "",
      `Open your secure signing invitation: ${invitationUrl}`,
      "",
      "This invitation expires in seven days.",
      "Email verification will be required before signing.",
      "",
      "If you were not expecting this request, contact the sender.",
    ].join("\n"),
    html: [
      `<p>Hello ${name},</p>`,
      `<p>You have been invited to review and sign <strong>${title}</strong>.</p>`,
      `<p><a href="${link}">Review and sign the agreement</a></p>`,
      "<p>This invitation expires in seven days. Email verification will be required before signing.</p>",
      "<p>If you were not expecting this request, contact the sender.</p>",
    ].join(""),
  };
}

export async function createSigningInvitation({
  organizationId,
  envelopeId,
  invitedById,
  prismaClient = prisma,
  sendEmail = sendOrganizationEmail,
  publicBaseUrl = process.env.SIGNING_PUBLIC_URL,
  now = new Date(),
}) {
  if (!organizationId || !envelopeId || !invitedById) {
    throw serviceError("Organisation, envelope and inviting user are required.");
  }

  const invitationToken = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256")
    .update(invitationToken)
    .digest("hex");

  const invitationUrl = buildInvitationUrl(invitationToken, publicBaseUrl);
  const expiresAt = new Date(now.getTime() + INVITATION_LIFETIME_MS);

  const prepared = await prismaClient.$transaction(async (tx) => {
    const envelope = await tx.signingEnvelope.findFirst({
      where: {
        id: envelopeId,
        organizationId,
      },
      include: {
        participants: {
          orderBy: { signingOrder: "asc" },
        },
      },
    });

    if (!envelope) {
      throw serviceError("Signing envelope not found.", 404);
    }

    if (envelope.actorId) {
      throw serviceError(
        "Public invitations for Actor-linked agreements require the Actor-specific signing authority workflow.",
        409
      );
    }

    if (!["DRAFT", "AWAITING_SIGNATURES"].includes(envelope.status)) {
      throw serviceError("This envelope is not accepting signing invitations.", 409);
    }

    if (!envelope.participants.length) {
      throw serviceError("This envelope has no signatories.", 409);
    }

    const completed = new Set(["SIGNED", "CLOSED"]);
    const participant = envelope.participants.find(
      (item) => !completed.has(item.status)
    );

    if (!participant) {
      throw serviceError("All signatories have already completed signing.", 409);
    }

    const earlierParticipants = envelope.participants.filter(
      (item) => item.signingOrder < participant.signingOrder
    );

    if (earlierParticipants.some((item) => !completed.has(item.status))) {
      throw serviceError("The previous signatory must complete signing first.", 409);
    }

    if (!["PENDING", "INVITED", "AWAITING_SIGNATURE"].includes(participant.status)) {
      throw serviceError("The next signatory is not eligible for invitation.", 409);
    }

    const existingInvitation = await tx.signingInvitation.findFirst({
      where: {
        participantId: participant.id,
        usedAt: null,
        revokedAt: null,
        expiresAt: { gt: now },
      },
    });

    if (existingInvitation) {
      throw serviceError("An active invitation already exists for this signatory.", 409);
    }

    await tx.signingInvitation.updateMany({
      where: {
        participantId: participant.id,
        usedAt: null,
        revokedAt: null,
      },
      data: { revokedAt: now },
    });

    const invitation = await tx.signingInvitation.create({
      data: {
        participantId: participant.id,
        tokenHash,
        expiresAt,
      },
    });

    const delivery = await tx.documentDelivery.create({
      data: {
        envelopeId: envelope.id,
        purpose: "SIGNING_INVITATION",
        recipientParticipantId: participant.id,
        recipientName: participant.name,
        recipientEmail: participant.email,
        status: "QUEUED",
        queuedAt: now,
      },
    });

    await tx.signingParticipant.update({
      where: { id: participant.id },
      data: {
        status: "INVITED",
        invitedAt: now,
      },
    });

    if (envelope.status === "DRAFT") {
      await tx.signingEnvelope.update({
        where: { id: envelope.id },
        data: { status: "AWAITING_SIGNATURES" },
      });
    }

    await tx.signingWorkflowEvent.create({
      data: {
        envelopeId: envelope.id,
        actorId: invitedById,
        eventType: "SIGNING_INVITATION_CREATED",
        fromStatus: envelope.status,
        toStatus: "AWAITING_SIGNATURES",
        metadata: {
          participantId: participant.id,
          signingOrder: participant.signingOrder,
          invitationId: invitation.id,
          deliveryId: delivery.id,
          expiresAt: expiresAt.toISOString(),
        },
      },
    });

    return {
      envelope,
      participant,
      invitation,
      delivery,
    };
  }, {
    isolationLevel: "Serializable",
  });

  const email = invitationEmail({
    participant: prepared.participant,
    envelope: prepared.envelope,
    invitationUrl,
  });

  let sent;

  try {
    sent = await sendEmail({
      organizationId,
      to: prepared.participant.email,
      subject: email.subject,
      text: email.text,
      html: email.html,
    });
  } catch {
    try {
      await prismaClient.$transaction(async (tx) => {
        await tx.signingInvitation.update({
          where: { id: prepared.invitation.id },
          data: { revokedAt: new Date() },
        });

        await tx.documentDelivery.update({
          where: { id: prepared.delivery.id },
          data: {
            status: "FAILED",
            attemptCount: { increment: 1 },
            failedAt: new Date(),
            lastError: "Signing invitation email could not be sent.",
          },
        });

        await tx.signingWorkflowEvent.create({
          data: {
            envelopeId: prepared.envelope.id,
            actorId: invitedById,
            eventType: "SIGNING_INVITATION_EMAIL_FAILED",
            fromStatus: "AWAITING_SIGNATURES",
            toStatus: "AWAITING_SIGNATURES",
            metadata: {
              participantId: prepared.participant.id,
              invitationId: prepared.invitation.id,
              deliveryId: prepared.delivery.id,
            },
          },
        });
      });
    } catch (updateError) {
      console.error("Failed invitation cleanup requires review:", updateError);
    }

    throw serviceError(
      "The invitation email could not be sent. Its delivery failure has been recorded where possible. You can retry with a new invitation.",
      502
    );
  }

  try {
    await prismaClient.documentDelivery.update({
      where: { id: prepared.delivery.id },
      data: {
        status: "SENT",
        attemptCount: { increment: 1 },
        providerMessageId: sent.messageId,
        sentAt: new Date(),
        lastError: null,
      },
    });
  } catch (trackingError) {
    console.error("Invitation email was accepted but delivery tracking failed:", trackingError);
    throw serviceError(
      "The email server accepted the invitation, but its delivery status could not be recorded. Check the delivery record before retrying.",
      503
    );
  }

  return {
    envelopeId: prepared.envelope.id,
    participantId: prepared.participant.id,
    invitationId: prepared.invitation.id,
    deliveryId: prepared.delivery.id,
    recipientEmail: prepared.participant.email,
    deliveryStatus: "SENT",
    expiresAt,
  };
}