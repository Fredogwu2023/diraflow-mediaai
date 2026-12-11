import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { prisma } from "../lib/prisma.js";
import { downloadStoredObjectToFile } from "./storage.service.js";
import { sendOrganizationEmail } from "./organization-email.service.js";

function serviceError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function safeFilename(reference) {
  const safe = String(reference || "agreement")
    .replace(/[^a-z0-9._-]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100);

  return `${safe || "agreement"}-signed.pdf`;
}

function distributionEmail({ participant, envelope, accessUrl }) {
  return {
    subject: `Completed agreement: ${envelope.title}`,
    text: [
      `Hello ${participant.name},`,
      "",
      `All signatories have completed the agreement: ${envelope.title}.`,
      accessUrl
        ? "The completed agreement is available through this secure access link. Email verification is required before downloading."
        : "The completed PDF agreement is attached to this email.",
      ...(accessUrl ? ["", `Secure access link: ${accessUrl}`] : []),
      "",
      `Agreement reference: ${envelope.reference}`,
      "",
      "This email confirms that the organisation's mail server accepted the message. It does not independently confirm delivery to the recipient's inbox.",
    ].join("\n"),
  };
}

export async function loadAndVerifyFinalPdfToFile({
  envelope,
  downloader = downloadStoredObjectToFile,
}) {
  const directory = await mkdtemp(
    path.join(tmpdir(), "diraflow-final-distribution-")
  );
  const filePath = path.join(directory, "completed-agreement.pdf");

  try {
    const metadata = await downloader({
      key: envelope.finalStorageKey,
      filePath,
    });

    if (
      !metadata ||
      metadata.contentType !== "application/pdf" ||
      !Number.isSafeInteger(Number(metadata.sizeBytes)) ||
      Number(metadata.sizeBytes) <= 0
    ) {
      throw serviceError(
        "The completed agreement PDF has invalid storage metadata.",
        409
      );
    }

    const hash = createHash("sha256");
    let sizeBytes = 0;
    let header = Buffer.alloc(0);

    for await (const chunk of createReadStream(filePath)) {
      sizeBytes += chunk.length;
      hash.update(chunk);

      if (header.length < 5) {
        header = Buffer.concat([header, chunk.subarray(0, 5 - header.length)]);
      }
    }

    if (sizeBytes !== Number(metadata.sizeBytes)) {
      throw serviceError(
        "The completed agreement PDF size could not be verified.",
        409
      );
    }

    if (hash.digest("hex") !== envelope.finalSha256) {
      throw serviceError(
        "The completed agreement PDF checksum does not match its recorded evidence.",
        409
      );
    }

    if (header.toString("ascii") !== "%PDF-") {
      throw serviceError(
        "The completed agreement is not a valid PDF file.",
        409
      );
    }

    return {
      directory,
      filePath,
      sizeBytes,
      cleanup: () => rm(directory, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

async function loadAndVerifyFinalPdf({ envelope, downloader }) {
  const verified = await loadAndVerifyFinalPdfToFile({
    envelope,
    downloader,
  });

  try {
    return await readFile(verified.filePath);
  } finally {
    await verified.cleanup();
  }
}
export async function distributeCompletedSigningAgreement({
  organizationId,
  envelopeId,
  distributedById,
  recipientParticipantId = null,
  prismaClient = prisma,
  storageDownloader = downloadStoredObjectToFile,
  sendEmail = sendOrganizationEmail,
  now = () => new Date(),
  maxAttachmentBytes = 30 * 1024 * 1024,
  publicBaseUrl: configuredPublicUrl =
    process.env.SIGNING_DELIVERY_PUBLIC_URL ||
    process.env.ORGANIZATION_INVITATION_PUBLIC_URL ||
    process.env.SIGNING_PUBLIC_URL,
}) {
  if (!organizationId || !envelopeId || !distributedById) {
    throw serviceError(
      "Organisation, agreement and distributing user are required."
    );
  }

  const envelope = await prismaClient.signingEnvelope.findFirst({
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
    throw serviceError("The signing agreement was not found.", 404);
  }

  if (
    envelope.status !== "SIGNED" ||
    !envelope.finalStorageKey ||
    !envelope.finalSha256 ||
    !envelope.finalisedAt
  ) {
    throw serviceError(
      "The agreement must be fully signed and its final PDF generated before distribution.",
      409
    );
  }

  if (
    !Array.isArray(envelope.participants) ||
    envelope.participants.length === 0 ||
    envelope.participants.some(
      (participant) =>
        participant.status !== "CLOSED" ||
        !participant.signedAt ||
        !participant.email
    )
  ) {
    throw serviceError(
      "Every recorded signatory must have completed signing before distribution.",
      409
    );
  }

  const distributionParticipants = recipientParticipantId
    ? envelope.participants.filter(
        (participant) => participant.id === recipientParticipantId
      )
    : envelope.participants;

  if (distributionParticipants.length === 0) {
    throw serviceError(
      "The selected signatory was not found on this agreement.",
      404
    );
  }

  const verifiedPdf = await loadAndVerifyFinalPdfToFile({
    envelope,
    downloader: storageDownloader,
  });

  try {
  const attachPdf = verifiedPdf.sizeBytes <= maxAttachmentBytes;
  const finalPdf = attachPdf ? await readFile(verifiedPdf.filePath) : null;

  let publicBaseUrl = null;

  if (!attachPdf) {
    if (!configuredPublicUrl) {
      await verifiedPdf.cleanup();
      throw serviceError(
        "Large agreement delivery requires SIGNING_DELIVERY_PUBLIC_URL or an existing signing public URL.",
        503
      );
    }

    let parsedPublicUrl;

    try {
      parsedPublicUrl = new URL(configuredPublicUrl);
    } catch {
      await verifiedPdf.cleanup();
      throw serviceError("The signing delivery public URL is invalid.", 503);
    }

    if (
      !["https:", "http:"].includes(parsedPublicUrl.protocol) ||
      (parsedPublicUrl.protocol === "http:" &&
        !["localhost", "127.0.0.1"].includes(parsedPublicUrl.hostname))
    ) {
      await verifiedPdf.cleanup();
      throw serviceError("The signing delivery public URL must use HTTPS.", 503);
    }

    publicBaseUrl = configuredPublicUrl.replace(/\/+$/, "");
  }

  const prepared = await prismaClient.$transaction(
    async (tx) => {
      const deliveries = [];

      for (const participant of distributionParticipants) {
        let delivery = await tx.documentDelivery.findFirst({
          where: {
            envelopeId: envelope.id,
            purpose: "FINAL_DISTRIBUTION",
            recipientParticipantId: participant.id,
          },
        });

        if (!delivery) {
          delivery = await tx.documentDelivery.create({
            data: {
              envelopeId: envelope.id,
              purpose: "FINAL_DISTRIBUTION",
              recipientParticipantId: participant.id,
              recipientName: participant.name,
              recipientEmail: participant.email.trim().toLowerCase(),
              status: "QUEUED",
              queuedAt: now(),
            },
          });

          await tx.signingWorkflowEvent.create({
            data: {
              envelopeId: envelope.id,
              actorId: distributedById,
              eventType: "FINAL_DISTRIBUTION_QUEUED",
              fromStatus: "SIGNED",
              toStatus: "SIGNED",
              metadata: {
                deliveryId: delivery.id,
                participantId: participant.id,
                finalSha256: envelope.finalSha256,
              },
            },
          });
        }

        deliveries.push({ delivery, participant });
      }

      return deliveries;
    },
    { isolationLevel: "Serializable" }
  );

  const results = [];

  for (const item of prepared) {
    const { delivery, participant } = item;

    if (delivery.status === "SENT" || delivery.status === "DELIVERED") {
      results.push({
        deliveryId: delivery.id,
        participantId: participant.id,
        recipientEmail: delivery.recipientEmail,
        status: delivery.status,
      });
      continue;
    }

    if (delivery.status !== "QUEUED") {
      results.push({
        deliveryId: delivery.id,
        participantId: participant.id,
        recipientEmail: delivery.recipientEmail,
        status: delivery.status,
      });
      continue;
    }

    const claimed = await prismaClient.documentDelivery.updateMany({
      where: {
        id: delivery.id,
        status: "QUEUED",
      },
      data: {
        status: "SENDING",
        attemptCount: { increment: 1 },
        lastError: null,
      },
    });

    if (claimed.count !== 1) {
      const current = await prismaClient.documentDelivery.findUnique({
        where: { id: delivery.id },
      });

      results.push({
        deliveryId: delivery.id,
        participantId: participant.id,
        recipientEmail: delivery.recipientEmail,
        status: current?.status || "IN_PROGRESS",
      });
      continue;
    }

    let accessUrl = null;
    let accessLinkTokenHash = null;
    let accessLinkExpiresAt = null;

    if (!attachPdf) {
      const accessToken = randomBytes(32).toString("base64url");
      accessLinkTokenHash = createHash("sha256")
        .update(accessToken, "utf8")
        .digest("hex");
      accessLinkExpiresAt = new Date(now().getTime() + 7 * 24 * 60 * 60 * 1000);
      accessUrl =
        `${publicBaseUrl}/api/signing/public/deliveries/` +
        `${encodeURIComponent(delivery.id)}/access?token=${encodeURIComponent(accessToken)}`;

      await prismaClient.documentDelivery.update({
        where: { id: delivery.id },
        data: {
          accessLinkTokenHash,
          accessLinkExpiresAt,
        },
      });
    }

    const email = distributionEmail({ participant, envelope, accessUrl });

    let sent;

    try {
      sent = await sendEmail({
        organizationId,
        to: delivery.recipientEmail,
        subject: email.subject,
        text: email.text,
        ...(attachPdf
          ? {
              attachments: [
                {
                  filename: safeFilename(envelope.reference),
                  content: finalPdf,
                  contentType: "application/pdf",
                },
              ],
            }
          : {}),
      });
    } catch {
      await prismaClient.documentDelivery.update({
        where: { id: delivery.id },
        data: {
          status: "FAILED",
          failedAt: now(),
          lastError: "The completed agreement email could not be sent.",
          nextAttemptAt: null,
          ...(!attachPdf
            ? { accessLinkTokenHash: null, accessLinkExpiresAt: null }
            : {}),
        },
      });

      await prismaClient.signingWorkflowEvent.create({
        data: {
          envelopeId: envelope.id,
          actorId: distributedById,
          eventType: "FINAL_DISTRIBUTION_FAILED",
          fromStatus: "SIGNED",
          toStatus: "SIGNED",
          metadata: {
            deliveryId: delivery.id,
            participantId: participant.id,
          },
        },
      });

      results.push({
        deliveryId: delivery.id,
        participantId: participant.id,
        recipientEmail: delivery.recipientEmail,
        status: "FAILED",
      });

      continue;
    }

    await prismaClient.documentDelivery.update({
      where: { id: delivery.id },
      data: {
        status: "SENT",
        providerMessageId: sent.messageId,
        sentAt: now(),
        lastError: null,
        failedAt: null,
      },
    });

    await prismaClient.signingWorkflowEvent.create({
      data: {
        envelopeId: envelope.id,
        actorId: distributedById,
        eventType: "FINAL_DISTRIBUTION_SENT",
        fromStatus: "SIGNED",
        toStatus: "SIGNED",
        metadata: {
          deliveryId: delivery.id,
          participantId: participant.id,
          providerMessageId: sent.messageId,
        },
      },
    });

    results.push({
      deliveryId: delivery.id,
      participantId: participant.id,
      recipientEmail: delivery.recipientEmail,
      status: "SENT",
    });
  }

  const sentCount = results.filter(
    (item) => item.status === "SENT" || item.status === "DELIVERED"
  ).length;

  const failedCount = results.filter(
    (item) => item.status === "FAILED" || item.status === "BOUNCED"
  ).length;

  const pendingCount = results.length - sentCount - failedCount;

  return {
    success: failedCount === 0,
    envelopeId: envelope.id,
    envelopeStatus: "SIGNED",
    finalSha256: envelope.finalSha256,
    recipientCount: results.length,
    sentCount,
    failedCount,
    pendingCount,
    deliveries: results,
  };
  } finally {
    await verifiedPdf.cleanup();
  }
}

// Re-queue one failed final-distribution delivery, then process only its signatory.
export async function retryFailedSigningDelivery({
  organizationId,
  envelopeId,
  deliveryId,
  distributedById,
  prismaClient = prisma,
  storageDownloader = downloadStoredObjectToFile,
  sendEmail = sendOrganizationEmail,
  now = () => new Date(),
  maxAttachmentBytes = 30 * 1024 * 1024,
  publicBaseUrl,
}) {
  if (!organizationId || !envelopeId || !deliveryId || !distributedById) {
    throw serviceError(
      "Organisation, agreement, delivery and distributing user are required."
    );
  }

  const envelope = await prismaClient.signingEnvelope.findFirst({
    where: { id: envelopeId, organizationId },
    include: {
      participants: {
        orderBy: { signingOrder: "asc" },
      },
    },
  });

  if (!envelope) {
    throw serviceError("The signing agreement was not found.", 404);
  }

  if (
    envelope.status !== "SIGNED" ||
    !envelope.finalStorageKey ||
    !envelope.finalSha256 ||
    !envelope.finalisedAt
  ) {
    throw serviceError(
      "The agreement must be fully signed before distribution can be retried.",
      409
    );
  }

  const delivery = await prismaClient.documentDelivery.findUnique({
    where: { id: deliveryId },
  });

  if (
    !delivery ||
    delivery.envelopeId !== envelope.id ||
    delivery.purpose !== "FINAL_DISTRIBUTION"
  ) {
    throw serviceError(
      "The final-distribution delivery was not found for this agreement.",
      404
    );
  }

  if (delivery.status !== "FAILED") {
    throw serviceError(
      "Only a failed final-distribution delivery can be retried.",
      409
    );
  }

  const participant = envelope.participants.find(
    (item) => item.id === delivery.recipientParticipantId
  );

  if (
    !participant ||
    participant.status !== "CLOSED" ||
    !participant.signedAt ||
    !participant.email ||
    participant.email.trim().toLowerCase() !==
      delivery.recipientEmail.trim().toLowerCase()
  ) {
    throw serviceError(
      "The delivery recipient is not a completed signatory on this agreement.",
      409
    );
  }

  await prismaClient.$transaction(async (tx) => {
    const queued = await tx.documentDelivery.updateMany({
      where: {
        id: delivery.id,
        envelopeId: envelope.id,
        purpose: "FINAL_DISTRIBUTION",
        status: "FAILED",
      },
      data: {
        status: "QUEUED",
        queuedAt: now(),
        failedAt: null,
        lastError: null,
        nextAttemptAt: null,
        accessLinkTokenHash: null,
        accessLinkExpiresAt: null,
      },
    });

    if (queued.count !== 1) {
      throw serviceError(
        "The delivery is no longer failed and cannot be retried.",
        409
      );
    }

    await tx.signingWorkflowEvent.create({
      data: {
        envelopeId: envelope.id,
        actorId: distributedById,
        eventType: "FINAL_DISTRIBUTION_RETRY_QUEUED",
        fromStatus: "FAILED",
        toStatus: "QUEUED",
        metadata: {
          deliveryId: delivery.id,
          participantId: participant.id,
        },
      },
    });
  });

  return distributeCompletedSigningAgreement({
    organizationId,
    envelopeId,
    distributedById,
    recipientParticipantId: participant.id,
    prismaClient,
    storageDownloader,
    sendEmail,
    now,
    maxAttachmentBytes,
    ...(publicBaseUrl ? { publicBaseUrl } : {}),
  });
}
