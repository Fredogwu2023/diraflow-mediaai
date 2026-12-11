import { createHash } from "node:crypto";
import { prisma } from "../lib/prisma.js";
import {
  loadAndVerifyFinalPdfToFile,
} from "./signing-distribution.service.js";
import {
  downloadStoredObjectToFile,
} from "./storage.service.js";

function serviceError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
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

function validDelivery(delivery, now) {
  return Boolean(
    delivery &&
    delivery.purpose === "FINAL_DISTRIBUTION" &&
    ["SENT", "DELIVERED"].includes(delivery.status) &&
    delivery.accessLinkTokenHash &&
    delivery.accessLinkExpiresAt &&
    delivery.accessLinkExpiresAt > now &&
    delivery.envelope?.status === "SIGNED" &&
    delivery.envelope.finalStorageKey &&
    /^[a-f0-9]{64}$/i.test(delivery.envelope.finalSha256 || "")
  );
}

export async function prepareSigningDeliveryDownload({
  deliveryId,
  downloadToken,
  prismaClient = prisma,
  storageDownloader = downloadStoredObjectToFile,
  now = new Date(),
  ipAddress = null,
  userAgent = null,
}) {
  if (
    typeof deliveryId !== "string" ||
    deliveryId.length < 1 ||
    deliveryId.length > 128 ||
    typeof downloadToken !== "string" ||
    downloadToken.length < 32 ||
    downloadToken.length > 256
  ) {
    throw serviceError("The document download authorisation is invalid.", 400);
  }

  const tokenHash = sha256(downloadToken);

  const authorised = await runSerializableTransaction(
    prismaClient,
    async (tx) => {
      const delivery = await tx.documentDelivery.findUnique({
        where: { id: deliveryId },
        include: { envelope: true },
      });

      if (!validDelivery(delivery, now)) {
        return {
          error: "This document is unavailable or its access link has expired.",
          statusCode: 410,
        };
      }

      const challenge = await tx.documentDeliveryAccessChallenge.updateMany({
        where: {
          deliveryId,
          status: "VERIFIED",
          accessTokenHash: tokenHash,
          accessExpiresAt: { gt: now },
          downloadedAt: null,
        },
        data: {
          downloadedAt: now,
          accessTokenHash: null,
          accessExpiresAt: null,
        },
      });

      if (challenge.count !== 1) {
        return {
          error: "This download authorisation is invalid, expired or already used. Request a new verification code.",
          statusCode: 401,
        };
      }

      await tx.documentDeliveryAccessEvent.create({
        data: {
          deliveryId,
          eventType: "DOWNLOAD_AUTHORISED",
          ipAddress,
          userAgent,
        },
      });

      return {
        deliveryId,
        envelope: delivery.envelope,
      };
    }
  );

  if (authorised.error) {
    throw serviceError(authorised.error, authorised.statusCode);
  }

  try {
    const verified = await loadAndVerifyFinalPdfToFile({
      envelope: authorised.envelope,
      downloader: storageDownloader,
    });

    return {
      ...verified,
      deliveryId: authorised.deliveryId,
      reference: authorised.envelope.reference,
      title: authorised.envelope.title,
    };
  } catch (error) {
    await prismaClient.documentDeliveryAccessEvent.create({
      data: {
        deliveryId: authorised.deliveryId,
        eventType: "DOWNLOAD_FAILED",
        metadata: {
          reason: "PDF verification or storage retrieval failed",
        },
        ipAddress,
        userAgent,
      },
    }).catch(() => {});

    throw error;
  }
}

export async function recordSigningDeliveryDownloadEvent({
  deliveryId,
  eventType,
  prismaClient = prisma,
  ipAddress = null,
  userAgent = null,
}) {
  if (
    typeof deliveryId !== "string" ||
    !["DOWNLOAD_COMPLETED", "DOWNLOAD_FAILED"].includes(eventType)
  ) {
    throw serviceError("Invalid download event.", 400);
  }

  await prismaClient.documentDeliveryAccessEvent.create({
    data: {
      deliveryId,
      eventType,
      ipAddress,
      userAgent,
    },
  });
}
