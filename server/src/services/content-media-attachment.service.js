import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { prisma } from "../lib/prisma.js";
import {
  downloadStoredObjectToFile,
  verifyStoredObject,
} from "./storage.service.js";
import { inspectAudioFile } from "./audio-metadata.service.js";

const RECORDED_VOICE_MIME_TYPES = new Set([
  "audio/mpeg",
  "audio/mp4",
  "audio/wav",
  "audio/ogg",
]);
const VISUAL_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "video/mp4",
  "video/webm",
]);

function attachmentError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function isMissingOrMismatchedObject(error) {
  return (
    error?.code === "ENOENT" ||
    error?.name === "NotFound" ||
    error?.name === "NoSuchKey" ||
    error?.$metadata?.httpStatusCode === 404 ||
    /size or content type does not match|size does not match storage metadata/i
      .test(String(error?.message || ""))
  );
}

function assertUniqueIds(ids, label, maximum) {
  if (
    !Array.isArray(ids) ||
    ids.length > maximum ||
    ids.some((id) => typeof id !== "string" || !id.trim()) ||
    new Set(ids).size !== ids.length
  ) {
    throw attachmentError(`${label} must contain unique valid asset IDs.`);
  }
}

async function sha256File(filePath) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex");
}

export async function inspectStoredRecordedVoiceAsset(asset) {
  if (
    !asset ||
    !RECORDED_VOICE_MIME_TYPES.has(asset.mimeType?.toLowerCase())
  ) {
    throw attachmentError("Recorded voice must be a supported audio file.");
  }

  const expectedSize = Number(asset.sizeBytes);
  if (!Number.isSafeInteger(expectedSize) || expectedSize < 1) {
    throw attachmentError("Recorded voice has invalid stored file metadata.");
  }

  try {
    await verifyStoredObject({
      key: asset.storageKey,
      expectedSize,
      expectedContentType: asset.mimeType,
    });
  } catch (error) {
    if (!isMissingOrMismatchedObject(error)) throw error;
    const invalidFile = attachmentError("Recorded voice file is unavailable or invalid.");
    invalidFile.cause = error;
    throw invalidFile;
  }

  let workDirectory;
  try {
    workDirectory = await mkdtemp(path.join(os.tmpdir(), "diraflow-voice-"));
    const extension = path.extname(asset.originalFilename || "").toLowerCase();
    const filePath = path.join(workDirectory, `recorded-voice${extension || ".audio"}`);
    let downloaded;
    try {
      downloaded = await downloadStoredObjectToFile({
        key: asset.storageKey,
        filePath,
      });
    } catch (error) {
      if (!isMissingOrMismatchedObject(error)) throw error;
      const invalidFile = attachmentError("Recorded voice file is unavailable or invalid.");
      invalidFile.cause = error;
      throw invalidFile;
    }

    if (
      downloaded.sizeBytes !== expectedSize ||
      downloaded.contentType !== asset.mimeType
    ) {
      throw attachmentError("Recorded voice file does not match its stored metadata.");
    }

    let metadata;
    try {
      metadata = inspectAudioFile(filePath);
    } catch (error) {
      throw attachmentError(
        `Recorded voice is not a readable audio file: ${error.message}`
      );
    }

    if (
      !Number.isFinite(metadata.durationInSeconds) ||
      metadata.durationInSeconds <= 0 ||
      !metadata.audioCodec
    ) {
      throw attachmentError("Recorded voice contains no readable audio stream.");
    }

    const fileInfo = await stat(filePath);
    return {
      durationFrames: Math.ceil(metadata.durationInSeconds * 30),
      durationSeconds: metadata.durationInSeconds,
      assetSizeBytes: fileInfo.size,
      assetSha256: await sha256File(filePath),
    };
  } finally {
    if (workDirectory) {
      await rm(workDirectory, { recursive: true, force: true });
    }
  }
}

export async function syncContentMediaAttachments({
  contentId,
  organizationId,
  workspaceId,
  visualAssetIds = [],
  recordedVoiceAssetId = null,
  advertisementAssetIds = [],
  prismaClient = prisma,
  recordedVoiceInspector = inspectStoredRecordedVoiceAsset,
  assetVerifier = verifyStoredObject,
}) {
  assertUniqueIds(visualAssetIds, "Visual assets", 500);
  assertUniqueIds(advertisementAssetIds, "Advertisement assets", 30);
  if (
    recordedVoiceAssetId !== null &&
    (typeof recordedVoiceAssetId !== "string" || !recordedVoiceAssetId.trim())
  ) {
    throw attachmentError("Recorded voice asset ID is invalid.");
  }

  const allIds = [
    ...visualAssetIds,
    ...(recordedVoiceAssetId ? [recordedVoiceAssetId] : []),
    ...advertisementAssetIds,
  ];
  if (new Set(allIds).size !== allIds.length) {
    throw attachmentError("An asset cannot be attached to a draft more than once.");
  }

  return prismaClient.$transaction(async (tx) => {
    const lockedDraft = await tx.$queryRaw`
      SELECT "id"
      FROM "Content"
      WHERE "id" = ${contentId}
        AND "organizationId" = ${organizationId}
        AND "workspaceId" = ${workspaceId}
        AND "status" = 'DRAFT'
      FOR UPDATE
    `;
    if (lockedDraft.length !== 1) {
      throw attachmentError("Editable draft content was not found in this workspace.", 404);
    }

    const content = await tx.content.findFirst({
      where: {
        id: contentId,
        organizationId,
        workspaceId,
        status: "DRAFT",
      },
      select: { id: true },
    });
    if (!content) {
      throw attachmentError("Editable draft content was not found in this workspace.", 404);
    }
    const priorHandoff = await tx.auditLog.findFirst({
      where: {
        organizationId,
        workspaceId,
        resource: "Content",
        resourceId: contentId,
        action: "CONTENT_PRODUCTION_SUBMITTED",
      },
    });
    if (priorHandoff) {
      throw attachmentError(
        "Media attachments cannot be changed after this draft has been handed to production.",
        409
      );
    }

    const directVisuals = await tx.mediaAsset.findMany({
      where: {
        contentId,
        organizationId,
        workspaceId,
        isAdvertisement: false,
        OR: [
          { mimeType: { startsWith: "image/" } },
          { mimeType: { startsWith: "video/" } },
        ],
      },
      select: { id: true },
    });

    const assets = allIds.length
      ? await tx.mediaAsset.findMany({
          where: {
            id: { in: allIds },
            organizationId,
            workspaceId,
            status: "AVAILABLE",
          },
          select: {
            id: true,
            contentId: true,
            originalFilename: true,
            mimeType: true,
            sizeBytes: true,
            storageKey: true,
            status: true,
            isAdvertisement: true,
            content: {
              select: {
                id: true,
                status: true,
                organizationId: true,
                workspaceId: true,
              },
            },
          },
        })
      : [];

    const assetsById = new Map(assets.map((asset) => [asset.id, asset]));
    if (assetsById.size !== allIds.length) {
      throw attachmentError(
        "Each selected asset must be available and belong to this organisation and workspace."
      );
    }

    for (const asset of assets) {
      const expectedSize = Number(asset.sizeBytes);
      if (!Number.isSafeInteger(expectedSize) || expectedSize < 1) {
        throw attachmentError(`"${asset.originalFilename}" has invalid file metadata.`);
      }
      try {
        await assetVerifier({
          key: asset.storageKey,
          expectedSize,
          expectedContentType: asset.mimeType,
        });
      } catch (error) {
        if (!isMissingOrMismatchedObject(error)) throw error;
        const verificationError = attachmentError(
          `"${asset.originalFilename}" is unavailable or does not match its stored file metadata.`
        );
        verificationError.cause = error;
        throw verificationError;
      }
    }

    for (const id of visualAssetIds) {
      const asset = assetsById.get(id);
      if (
        !VISUAL_MIME_TYPES.has(asset.mimeType.toLowerCase()) ||
        asset.isAdvertisement
      ) {
        throw attachmentError(
          `"${asset.originalFilename}" is not an eligible programme visual.`
        );
      }
    }

    for (const id of advertisementAssetIds) {
      const asset = assetsById.get(id);
      if (
        !asset.isAdvertisement ||
        !asset.mimeType.toLowerCase().startsWith("video/") ||
        asset.content?.status !== "APPROVED" ||
        asset.content?.organizationId !== organizationId ||
        asset.content?.workspaceId !== workspaceId
      ) {
        throw attachmentError(
          `"${asset.originalFilename}" is not an approved advertisement in this workspace.`
        );
      }
    }

    let recordedVoiceMetadata = null;
    if (recordedVoiceAssetId) {
      const asset = assetsById.get(recordedVoiceAssetId);
      if (!RECORDED_VOICE_MIME_TYPES.has(asset.mimeType.toLowerCase())) {
        throw attachmentError(
          `"${asset.originalFilename}" is not a supported recorded voice file.`
        );
      }
      recordedVoiceMetadata = await recordedVoiceInspector(asset);
      if (
        !recordedVoiceMetadata ||
        !Number.isSafeInteger(recordedVoiceMetadata.durationFrames) ||
        recordedVoiceMetadata.durationFrames < 1 ||
        !Number.isFinite(recordedVoiceMetadata.durationSeconds) ||
        recordedVoiceMetadata.durationSeconds <= 0 ||
        !Number.isSafeInteger(recordedVoiceMetadata.assetSizeBytes) ||
        recordedVoiceMetadata.assetSizeBytes < 1 ||
        !/^[a-f0-9]{64}$/i.test(recordedVoiceMetadata.assetSha256 || "")
      ) {
        throw attachmentError("Recorded voice file integrity could not be verified.");
      }
    }

    await tx.contentMediaAttachment.deleteMany({ where: { contentId } });

    const attachments = [
      ...visualAssetIds.map((mediaAssetId, sortOrder) => ({
        contentId,
        mediaAssetId,
        role: "VISUAL",
        sortOrder,
      })),
      ...(recordedVoiceAssetId
        ? [{
            contentId,
            mediaAssetId: recordedVoiceAssetId,
            role: "RECORDED_VOICE",
            slot: "primary",
            sortOrder: 0,
            durationFrames: recordedVoiceMetadata.durationFrames,
            durationSeconds: recordedVoiceMetadata.durationSeconds,
            assetSizeBytes: BigInt(recordedVoiceMetadata.assetSizeBytes),
            assetSha256: recordedVoiceMetadata.assetSha256,
          }]
        : []),
      ...advertisementAssetIds.map((mediaAssetId, sortOrder) => ({
        contentId,
        mediaAssetId,
        role: "ADVERTISEMENT",
        sortOrder,
      })),
    ];

    if (attachments.length) {
      await tx.contentMediaAttachment.createMany({ data: attachments });
    }

    const removedDirectVisuals = directVisuals
      .map((asset) => asset.id)
      .filter((id) => !visualAssetIds.includes(id));
    if (removedDirectVisuals.length) {
      await tx.mediaAsset.updateMany({
        where: {
          id: { in: removedDirectVisuals },
          contentId,
          organizationId,
          workspaceId,
        },
        data: { contentId: null },
      });
    }

    return tx.contentMediaAttachment.findMany({
      where: { contentId },
      orderBy: [{ role: "asc" }, { sortOrder: "asc" }],
      include: {
        mediaAsset: {
          select: {
            id: true,
            originalFilename: true,
            mimeType: true,
            status: true,
            isAdvertisement: true,
          },
        },
      },
    });
  });
}
