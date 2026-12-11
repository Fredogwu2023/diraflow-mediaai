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
import { inspectStoredRecordedVoiceAsset } from "./content-media-attachment.service.js";
import { assertActorAssetsConsent } from "./actor-consent.service.js";

const MAX_PROGRAMME_SECONDS = 45 * 60;
const MAX_MACUS_FINAL_SECONDS = 60 * 60;
const MIN_PROGRAMME_SECONDS = 60;
const MIN_PRODUCTION_PROGRAMME_SECONDS = 60;
const MAX_PRODUCTION_PROGRAMME_SECONDS = 45 * 60;
const SEGMENT_SECONDS = 60;
const MAX_COMMERCIALS = 30;
const ALLOWED_FPS = [24, 25, 30, 50, 60];
const ALLOWED_RESOLUTIONS = ["720p", "1080p", "4k"];
const ALLOWED_MURIVO_LANGUAGES = [
  "english",
  "yoruba",
  "hausa",
  "igbo",
  "swahili",
  "twi",
  "luganda",
  "fulfulde",
  "luo",
];
function validationError(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

function positiveInteger(value, label) {
  if (!Number.isInteger(value) || value <= 0) {
    throw validationError(`${label} must be a positive whole number.`);
  }
  return value;
}

function validateProductionProgrammeDuration(value) {
  if (
    !Number.isInteger(value) ||
    value < MIN_PRODUCTION_PROGRAMME_SECONDS ||
    value > MAX_PRODUCTION_PROGRAMME_SECONDS
  ) {
    throw validationError(
      "Programme duration must be between 1 and 45 minutes."
    );
  }
}

function approvedCommercialAssetWhere({ organizationId, workspaceId }) {
  return {
    organizationId,
    workspaceId,
    status: "AVAILABLE",
    isAdvertisement: true,
    mimeType: { startsWith: "video/" },
    content: {
      is: {
        organizationId,
        workspaceId,
        status: "APPROVED",
      },
    },
  };
}

export function isRenderEligibleAdvertisement(asset, project) {
  return Boolean(
    asset &&
    project &&
    asset.isAdvertisement === true &&
    asset.status === "AVAILABLE" &&
    asset.mimeType?.toLowerCase().startsWith("video/") &&
    asset.organizationId === project.organizationId &&
    asset.workspaceId === project.workspaceId &&
    asset.content?.status === "APPROVED" &&
    asset.content?.organizationId === project.organizationId &&
    asset.content?.workspaceId === project.workspaceId
  );
}

async function findApprovedCommercialAssets({
  assetIds,
  organizationId,
  workspaceId,
  prismaClient = prisma,
}) {
  if (!Array.isArray(assetIds) || assetIds.length > MAX_COMMERCIALS) {
    throw validationError(`Select between 0 and ${MAX_COMMERCIALS} advertisements.`);
  }

  if (assetIds.some((id) => typeof id !== "string" || !id.trim())) {
    throw validationError("Advertisement asset IDs must be non-empty strings.");
  }

  if (new Set(assetIds).size !== assetIds.length) {
    throw validationError("An advertisement asset cannot be selected more than once.");
  }

  if (assetIds.length === 0) return [];

  const assets = await prismaClient.mediaAsset.findMany({
    where: {
      ...approvedCommercialAssetWhere({ organizationId, workspaceId }),
      id: { in: assetIds },
    },
    select: {
      id: true,
      contentId: true,
      originalFilename: true,
      mimeType: true,
      sizeBytes: true,
      storageKey: true,
      isAdvertisement: true,
      content: { select: { id: true, title: true, status: true } },
    },
  });

  if (assets.length !== assetIds.length) {
    throw validationError(
      "Each advertisement must be an available video asset linked to approved content in this workspace and explicitly marked as an advertisement."
    );
  }

  const assetsById = new Map(assets.map((asset) => [asset.id, asset]));
  return assetIds.map((id) => assetsById.get(id));
}

async function sha256File(filePath) {
  const hash = createHash("sha256");

  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }

  return hash.digest("hex");
}

function invalidCommercialAsset(asset, cause) {
  const error = validationError(
    `Advertisement "${asset.originalFilename}" is missing, invalid, or could not be verified.`
  );
  error.cause = cause;
  return error;
}

function isMissingOrMismatchedObject(error) {
  if (
    error?.code === "ENOENT" ||
    error?.name === "NotFound" ||
    error?.name === "NoSuchKey" ||
    error?.$metadata?.httpStatusCode === 404
  ) {
    return true;
  }

  return /size or content type does not match|size does not match storage metadata/i
    .test(String(error?.message || ""));
}

async function inspectStoredCommercialAsset(asset, fps) {
  let workDirectory;
  const expectedSize = Number(asset.sizeBytes);
  if (!Number.isSafeInteger(expectedSize) || expectedSize < 1) {
    throw invalidCommercialAsset(asset);
  }

  try {
    await verifyStoredObject({
      key: asset.storageKey,
      expectedSize,
      expectedContentType: asset.mimeType,
    });
  } catch (error) {
    if (isMissingOrMismatchedObject(error)) {
      throw invalidCommercialAsset(asset, error);
    }
    throw error;
  }

  try {
    workDirectory = await mkdtemp(path.join(os.tmpdir(), "diraflow-ad-"));
    const extension = path.extname(asset.originalFilename || "").toLowerCase();
    const filePath = path.join(workDirectory, `advertisement${extension || ".video"}`);
    let downloaded;
    try {
      downloaded = await downloadStoredObjectToFile({
        key: asset.storageKey,
        filePath,
      });
    } catch (error) {
      if (isMissingOrMismatchedObject(error)) {
        throw invalidCommercialAsset(asset, error);
      }
      throw error;
    }

    if (
      downloaded.sizeBytes !== expectedSize ||
      downloaded.contentType !== asset.mimeType
    ) {
      throw invalidCommercialAsset(asset);
    }

    const { getVideoMetadata } = await import("@remotion/renderer");
    let metadata;
    try {
      metadata = await getVideoMetadata(filePath);
    } catch (error) {
      throw invalidCommercialAsset(asset, error);
    }
    const sourceDurationSeconds = metadata.durationInSeconds;

    if (!Number.isFinite(sourceDurationSeconds) || sourceDurationSeconds <= 0) {
      throw invalidCommercialAsset(asset);
    }

    const durationFrames = Math.ceil(sourceDurationSeconds * fps);
    if (!Number.isSafeInteger(durationFrames) || durationFrames < 1) {
      throw invalidCommercialAsset(asset);
    }

    const fileInfo = await stat(filePath);

    return {
      sourceDurationSeconds,
      durationFrames,
      durationSeconds: durationFrames / fps,
      assetSizeBytes: fileInfo.size,
      assetSha256: await sha256File(filePath),
    };
  } finally {
    if (workDirectory) {
      await rm(workDirectory, { recursive: true, force: true });
    }
  }
}

export async function listApprovedCommercialAssets({
  organizationId,
  workspaceId,
  search = "",
  limit = 100,
  offset = 0,
  prismaClient = prisma,
}) {
  const normalizedSearch = typeof search === "string" ? search.trim() : "";
  if (
    normalizedSearch.length > 120 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100 ||
    !Number.isInteger(offset) ||
    offset < 0
  ) {
    throw validationError("Advertisement search or pagination is invalid.");
  }

  const assets = await prismaClient.mediaAsset.findMany({
    where: {
      ...approvedCommercialAssetWhere({ organizationId, workspaceId }),
      ...(normalizedSearch
        ? {
            OR: [
              {
                originalFilename: {
                  contains: normalizedSearch,
                  mode: "insensitive",
                },
              },
              {
                content: {
                  is: {
                    title: {
                      contains: normalizedSearch,
                      mode: "insensitive",
                    },
                  },
                },
              },
            ],
          }
        : {}),
    },
    orderBy: { createdAt: "desc" },
    skip: offset,
    take: limit + 1,
    select: {
      id: true,
      contentId: true,
      originalFilename: true,
      mimeType: true,
      sizeBytes: true,
      isAdvertisement: true,
      content: { select: { id: true, title: true, status: true } },
    },
  });

  return assets.map((asset) => ({
    id: asset.id,
    contentId: asset.contentId,
    contentTitle: asset.content?.title || "",
    originalFilename: asset.originalFilename,
    mimeType: asset.mimeType,
    sizeBytes: String(asset.sizeBytes),
    isAdvertisement: asset.isAdvertisement === true,
  }));
}

export async function inspectApprovedCommercialAssets({
  assetIds,
  organizationId,
  workspaceId,
  fps = 30,
  prismaClient = prisma,
  assetInspector = inspectStoredCommercialAsset,
}) {
  if (!ALLOWED_FPS.includes(fps)) {
    throw validationError("Unsupported frame rate.");
  }

  const assets = await findApprovedCommercialAssets({
    assetIds,
    organizationId,
    workspaceId,
    prismaClient,
  });

  return Promise.all(
    assets.map(async (asset) => {
      const inspection = await assetInspector(asset, fps);

      if (
        !inspection ||
        !Number.isFinite(inspection.sourceDurationSeconds) ||
        inspection.sourceDurationSeconds <= 0 ||
        !Number.isSafeInteger(inspection.durationFrames) ||
        inspection.durationFrames < 1 ||
        inspection.durationFrames <
          Math.ceil(inspection.sourceDurationSeconds * fps) ||
        !Number.isSafeInteger(inspection.assetSizeBytes) ||
        inspection.assetSizeBytes < 1 ||
        !/^[a-f0-9]{64}$/i.test(inspection.assetSha256 || "")
      ) {
        throw validationError(
          `Advertisement "${asset.originalFilename}" is missing valid video duration or file-integrity metadata.`
        );
      }

      return {
        id: asset.id,
        contentId: asset.contentId,
        contentTitle: asset.content?.title || "",
        originalFilename: asset.originalFilename,
        mimeType: asset.mimeType,
        sizeBytes: String(asset.sizeBytes),
        ...inspection,
        durationSeconds: inspection.durationFrames / fps,
      };
    })
  );
}

function placeCommercialAssets(assets, sceneCount) {
  if (assets.length >= sceneCount) {
    throw validationError(
      "Selected advertisements must fit between programme scenes."
    );
  }

  return assets.map((asset, index) => ({
    commercialIndex: index + 1,
    afterSceneIndex: Math.floor(((index + 1) * sceneCount) / (assets.length + 1)),
    visualAssetId: asset.id,
    durationFrames: asset.durationFrames,
    durationSeconds: asset.durationSeconds,
    sourceDurationSeconds: asset.sourceDurationSeconds,
    assetSizeBytes: Number(asset.assetSizeBytes),
    assetSha256: asset.assetSha256,
  }));
}

export function buildVideoTimeline(config) {
  const timeline = [];
  let cursor = 0;
  let programmeCursor = 0;

  config.scenes.forEach((scene, index) => {
    const durationFrames = scene.durationSeconds * config.fps;

    timeline.push({
      type: "SCENE",
      sceneIndex: index + 1,
      startFrame: cursor,
      endFrame: cursor + durationFrames - 1,
      durationFrames,
      narrationStartFrame: programmeCursor,
      scene,
    });

    cursor += durationFrames;
    programmeCursor += durationFrames;

    for (const commercial of config.commercials) {
      if (commercial.afterSceneIndex !== index + 1) continue;

      const commercialFrames =
        commercial.durationFrames ??
        Math.ceil(commercial.durationSeconds * config.fps);

      timeline.push({
        type: "COMMERCIAL",
        commercialIndex: commercial.commercialIndex,
        afterSceneIndex: commercial.afterSceneIndex,
        startFrame: cursor,
        endFrame: cursor + commercialFrames - 1,
        durationFrames: commercialFrames,
        commercial,
      });

      cursor += commercialFrames;
    }
  });

  return {
    timeline,
    totalFrames: cursor,
    finalDurationSeconds: cursor / config.fps,
  };
}

export function allocateNarratedSceneDurations(
  sceneDurationsInSeconds,
  fps,
  programmeDurationSeconds,
) {
  if (
    !Array.isArray(sceneDurationsInSeconds) ||
    sceneDurationsInSeconds.length === 0 ||
    !Number.isInteger(fps) ||
    fps <= 0 ||
    !Number.isInteger(programmeDurationSeconds) ||
    programmeDurationSeconds <= 0 ||
    sceneDurationsInSeconds.some(
      (duration) => !Number.isFinite(duration) || duration <= 0,
    )
  ) {
    throw validationError("Generated narration duration metadata is invalid.");
  }

  const exactTotalFrames = sceneDurationsInSeconds.reduce(
    (total, duration) => total + duration * fps,
    0,
  );
  const targetFrames = programmeDurationSeconds * fps;
  if (Math.abs(exactTotalFrames - targetFrames) > 1) {
    throw validationError(
      `Generated narration is ${(
        exactTotalFrames / fps
      ).toFixed(3)}s; it must match the ${programmeDurationSeconds}s programme duration within one frame. No padding or time stretching was applied.`,
    );
  }

  let exactBoundary = 0;
  let roundedBoundary = 0;
  return sceneDurationsInSeconds.map((duration) => {
    exactBoundary += duration * fps;
    const nextRoundedBoundary = Math.round(exactBoundary);
    const frames = nextRoundedBoundary - roundedBoundary;
    roundedBoundary = nextRoundedBoundary;
    if (frames < 1) {
      throw validationError(
        "Generated narration contains a scene shorter than one video frame.",
      );
    }
    return frames / fps;
  });
}

export function buildSegments(finalDurationSeconds, fps) {
  const totalFrames = Math.round(finalDurationSeconds * fps);
  const segmentFrames = SEGMENT_SECONDS * fps;
  const segments = [];

  for (
    let startFrame = 0;
    startFrame < totalFrames;
    startFrame += segmentFrames
  ) {
    const endFrame = Math.min(
      startFrame + segmentFrames - 1,
      totalFrames - 1
    );

    segments.push({
      sequence: segments.length + 1,
      startFrame,
      endFrame,
      durationFrames: endFrame - startFrame + 1,
    });
  }

  return segments;
}

function normalizeVideoConfig(input, { allowTestCommercialSettings = false } = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw validationError("Video configuration must be an object.");
  }
  if (
    input.recordedVoiceAssetId !== undefined &&
    input.recordedVoiceAssetId !== null &&
    (typeof input.recordedVoiceAssetId !== "string" ||
      !input.recordedVoiceAssetId.trim())
  ) {
    throw validationError("Recorded voice asset ID is invalid.");
  }
  const language = input.language ?? "english";

  if (!ALLOWED_MURIVO_LANGUAGES.includes(language)) {
    throw validationError("Unsupported Murivo narration language.");
  }

  const speaker = input.speaker ?? 0;

  if (!Number.isInteger(speaker) || speaker < 0) {
    throw validationError("Murivo speaker must be a non-negative whole number.");
  }

  const speechSpeed =
    input.speechSpeed ??
    (["yoruba", "hausa", "igbo"].includes(language) ? 0.75 : 1.0);

  if (
    typeof speechSpeed !== "number" ||
    !Number.isFinite(speechSpeed) ||
    speechSpeed <= 0 ||
    speechSpeed > 2
  ) {
    throw validationError("Murivo speech speed must be greater than 0 and no more than 2.");
  }
  const fps = input.fps ?? 30;
  if (!ALLOWED_FPS.includes(fps)) {
    throw validationError("Unsupported frame rate.");
  }

  const resolution = input.resolution ?? "1080p";

  if (!ALLOWED_RESOLUTIONS.includes(resolution)) {
    throw validationError("Unsupported video resolution.");
  }

  if (!Array.isArray(input.scenes) || input.scenes.length === 0) {
    throw validationError("At least one programme scene is required.");
  }

  if (input.scenes.length > 500) {
    throw validationError("A project cannot contain more than 500 scenes.");
  }

  const scenes = input.scenes.map((scene, index) => {
    if (!scene || typeof scene !== "object" || Array.isArray(scene)) {
      throw validationError(`Scene ${index + 1} is invalid.`);
    }

    const durationSeconds = positiveInteger(
      scene.durationSeconds,
      `Scene ${index + 1} duration`
    );

    if (typeof scene.title !== "string" || !scene.title.trim()) {
      throw validationError(`Scene ${index + 1} requires a title.`);
    }

    return {
      title: scene.title.trim().slice(0, 200),
      description:
        typeof scene.description === "string"
          ? scene.description.slice(0, 5000)
          : "",
      durationSeconds,
      visualAssetId:
        typeof scene.visualAssetId === "string"
          ? scene.visualAssetId
          : null,
      narration:
        typeof scene.narration === "string"
          ? scene.narration.slice(0, 10000)
          : "",
    };
  });

  if (input.commercialSettings !== undefined && !allowTestCommercialSettings) {
    throw validationError(
      "Select approved advertisement video assets instead of entering commercial durations."
    );
  }

  let commercialsInput = input.commercials ?? [];
  if (input.commercialSettings !== undefined) {
    const settings = input.commercialSettings;
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
      throw validationError("Test commercial settings must be an object.");
    }

    const count = settings.count ?? 0;
    const durationSeconds = settings.durationSeconds;
    if (
      !Number.isInteger(count) ||
      count < 0 ||
      count > MAX_COMMERCIALS ||
      (count > 0 &&
        (!Number.isInteger(durationSeconds) || durationSeconds < 1))
    ) {
      throw validationError("Test commercial settings are invalid.");
    }

    if (count >= scenes.length && count > 0) {
      throw validationError(
        "Commercial breaks must fit between programme scenes."
      );
    }

    commercialsInput = Array.from({ length: count }, (_, index) => ({
      durationSeconds,
      afterSceneIndex: Math.floor(((index + 1) * scenes.length) / (count + 1)),
    }));
  }

  if (
    !Array.isArray(commercialsInput) ||
    commercialsInput.length > MAX_COMMERCIALS
  ) {
    throw validationError(
      "Commercials must be an array of no more than 30 items."
    );
  }

  const commercials = commercialsInput.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw validationError(`Commercial ${index + 1} is invalid.`);
    }

    const afterSceneIndex = item.afterSceneIndex;

    if (
      !Number.isInteger(afterSceneIndex) ||
      afterSceneIndex < 1 ||
      afterSceneIndex >= scenes.length
    ) {
      throw validationError(
        `Commercial ${index + 1} must be placed between programme scenes.`
      );
    }

    const durationFrames = item.durationFrames ??
      (allowTestCommercialSettings
        ? positiveInteger(item.durationSeconds, `Commercial ${index + 1} duration`) * fps
        : null);
    if (!Number.isSafeInteger(durationFrames) || durationFrames < 1) {
      throw validationError(
        `Commercial ${index + 1} must have a verified positive frame duration.`
      );
    }

    return {
      commercialIndex: index + 1,
      durationFrames,
      durationSeconds: durationFrames / fps,
      afterSceneIndex,
      visualAssetId: typeof item.visualAssetId === "string"
        ? item.visualAssetId
        : null,
      sourceDurationSeconds: item.sourceDurationSeconds ?? durationFrames / fps,
      assetSizeBytes: item.assetSizeBytes ?? null,
      assetSha256: item.assetSha256 ?? null,
    };
  });

  const sceneDuration = scenes.reduce(
    (total, scene) => total + scene.durationSeconds,
    0
  );

  const programmeDurationSeconds = positiveInteger(
    input.programmeDurationSeconds,
    "Programme duration"
  );

  if (
    programmeDurationSeconds < MIN_PROGRAMME_SECONDS ||
    programmeDurationSeconds > MAX_PROGRAMME_SECONDS
  ) {
    throw validationError(
      "Programme duration must be between 1 and 45 minutes."
    );
  }

  if (sceneDuration !== programmeDurationSeconds) {
    throw validationError(
      `Scene durations total ${sceneDuration} seconds; they must equal the programme duration of ${programmeDurationSeconds} seconds.`
    );
  }

  const commercialDurationFrames = commercials.reduce(
    (total, item) => total + item.durationFrames,
    0,
  );
  const finalDurationFrames =
    programmeDurationSeconds * fps + commercialDurationFrames;

  const config = {
    fps,
    resolution,
    scenes,
    commercials,
    programmeDurationSeconds,
    commercialDurationFrames,
    commercialDurationSeconds: commercialDurationFrames / fps,
    finalDurationFrames,
    finalDurationSeconds: finalDurationFrames / fps,
    ttsProvider: "murivo",
    narrationSource: input.recordedVoiceAssetId
      ? "RECORDED_VOICE"
      : "MURIVO",
    recordedVoiceAssetId:
      typeof input.recordedVoiceAssetId === "string"
        ? input.recordedVoiceAssetId
        : null,
    recordedVoiceDurationFrames: input.recordedVoiceDurationFrames ?? null,
    recordedVoiceDurationSeconds:
      input.recordedVoiceDurationSeconds ?? null,
    recordedVoiceAssetSizeBytes: input.recordedVoiceAssetSizeBytes ?? null,
    recordedVoiceAssetSha256: input.recordedVoiceAssetSha256 ?? null,
    language,
    speaker,
    speechSpeed,
    voiceId:
      typeof input.voiceId === "string" ? input.voiceId : null,
    musicAssetId:
      typeof input.musicAssetId === "string" ? input.musicAssetId : null,
    script:
      typeof input.script === "string"
        ? input.script.slice(0, 100000)
        : "",
  };

  const builtTimeline = buildVideoTimeline(config);

  if (
    builtTimeline.finalDurationSeconds !==
    config.finalDurationSeconds
  ) {
    throw new Error("Video timeline duration validation failed.");
  }

  return {
    ...config,
    timeline: builtTimeline.timeline,
    totalFrames: builtTimeline.totalFrames,
  };
}

export function validateProductionVideoConfig(
  input,
  { commercialPolicy = "MACUS" } = {}
) {
  validateProductionProgrammeDuration(input?.programmeDurationSeconds);
  if (!["MACUS", "LIVE_NEWS"].includes(commercialPolicy)) {
    throw validationError("Production commercial policy is invalid.");
  }

  const config = normalizeVideoConfig(input);
  config.commercialPolicy = commercialPolicy;

  const commercialCount = config.commercials.length;
  if (commercialPolicy === "LIVE_NEWS") {
    if (commercialCount > 2) {
      throw validationError("Live News can include no more than 2 commercials.");
    }
  } else {
    let maximumCommercialCount = null;
    if (
      config.programmeDurationSeconds >= 5 * 60 &&
      config.programmeDurationSeconds < 15 * 60
    ) {
      maximumCommercialCount = 1;
    } else if (
      config.programmeDurationSeconds >= 15 * 60 &&
      config.programmeDurationSeconds < 30 * 60
    ) {
      maximumCommercialCount = 2;
    } else if (
      config.programmeDurationSeconds >= 30 * 60 &&
      config.programmeDurationSeconds <= 45 * 60
    ) {
      maximumCommercialCount = 3;
    }

    if (
      maximumCommercialCount !== null &&
      commercialCount > maximumCommercialCount
    ) {
      throw validationError(
        `A ${Math.floor(config.programmeDurationSeconds / 60)}-minute programme can include no more than ${maximumCommercialCount} commercial(s).`
      );
    }

    if (
      config.programmeDurationSeconds >= 30 * 60 &&
      config.programmeDurationSeconds <= 45 * 60 &&
      config.commercialDurationFrames > 15 * 60 * config.fps
    ) {
      throw validationError(
        "Commercial runtime for a 30–45-minute programme cannot exceed 15 minutes."
      );
    }
  }

  if (
    commercialPolicy === "MACUS" &&
    config.finalDurationSeconds > MAX_MACUS_FINAL_SECONDS
  ) {
    throw validationError(
      "Macus final runtime, including commercials, cannot exceed 60 minutes."
    );
  }

  if (config.recordedVoiceAssetId) {
    if (
      !Number.isSafeInteger(config.recordedVoiceDurationFrames) ||
      config.recordedVoiceDurationFrames < 1 ||
      !Number.isFinite(config.recordedVoiceDurationSeconds) ||
      config.recordedVoiceDurationSeconds <= 0 ||
      Math.ceil(config.recordedVoiceDurationSeconds * 30) !==
        config.recordedVoiceDurationFrames ||
      Math.abs(
        config.recordedVoiceDurationSeconds * config.fps -
          config.programmeDurationSeconds * config.fps
      ) > 1 ||
      !Number.isSafeInteger(config.recordedVoiceAssetSizeBytes) ||
      config.recordedVoiceAssetSizeBytes < 1 ||
      !/^[a-f0-9]{64}$/i.test(config.recordedVoiceAssetSha256 || "")
    ) {
      throw validationError(
        "Recorded voice duration must match the programme duration within one frame, and its file integrity must be verified."
      );
    }
  } else if (
    config.recordedVoiceDurationFrames !== null ||
    config.recordedVoiceDurationSeconds !== null ||
    config.recordedVoiceAssetSizeBytes !== null ||
    config.recordedVoiceAssetSha256 !== null
  ) {
    throw validationError("Recorded voice integrity metadata has no selected asset.");
  }

  for (const [index, commercial] of config.commercials.entries()) {
    if (
      !commercial.visualAssetId ||
      !Number.isSafeInteger(commercial.assetSizeBytes) ||
      commercial.assetSizeBytes < 1 ||
      !/^[a-f0-9]{64}$/i.test(commercial.assetSha256 || "") ||
      !Number.isFinite(commercial.sourceDurationSeconds) ||
      commercial.sourceDurationSeconds <= 0 ||
      commercial.durationFrames < Math.ceil(
        commercial.sourceDurationSeconds * config.fps
      )
    ) {
      throw validationError(
        `Commercial ${index + 1} must reference a verified advertisement video asset.`
      );
    }
  }

  return config;
}

export function validateVideoConfigForTests(input) {
  return normalizeVideoConfig(input, { allowTestCommercialSettings: true });
}

async function buildSubmittedProductionConfig(input, {
  organizationId,
  workspaceId,
  prismaClient = prisma,
  assetInspector = inspectStoredCommercialAsset,
}) {
  if (input?.commercialSettings !== undefined) {
    throw validationError(
      "Select approved advertisement video assets instead of entering commercial durations."
    );
  }
  if (Array.isArray(input?.commercials) && input.commercials.length > 0) {
    throw validationError(
      "Commercials must be selected from approved advertisement video assets."
    );
  }

  const baseConfig = validateProductionVideoConfig(
    {
      ...input,
      commercials: [],
    },
    { commercialPolicy: "MACUS" }
  );
  const selectedAssets = await inspectApprovedCommercialAssets({
    assetIds: input.commercialAssetIds ?? [],
    organizationId,
    workspaceId,
    fps: baseConfig.fps,
    prismaClient,
    assetInspector,
  });
  const commercials = placeCommercialAssets(
    selectedAssets,
    baseConfig.scenes.length
  );

  return validateProductionVideoConfig(
    {
      ...baseConfig,
      commercials,
    },
    { commercialPolicy: "MACUS" }
  );
}

async function revalidateStoredCommercialAssets(config, {
  organizationId,
  workspaceId,
  prismaClient = prisma,
  assetInspector = inspectStoredCommercialAsset,
}) {
  if (config.commercials.length === 0) return;

  const inspected = await inspectApprovedCommercialAssets({
    assetIds: config.commercials.map((commercial) => commercial.visualAssetId),
    organizationId,
    workspaceId,
    fps: config.fps,
    prismaClient,
    assetInspector,
  });

  for (const [index, actual] of inspected.entries()) {
    const pinned = config.commercials[index];
    if (
      actual.assetSha256 !== pinned.assetSha256 ||
      Number(actual.sizeBytes) !== pinned.assetSizeBytes ||
      actual.durationFrames !== pinned.durationFrames ||
      actual.sourceDurationSeconds !== pinned.sourceDurationSeconds
    ) {
      throw validationError(
        `Advertisement "${actual.originalFilename}" changed after project creation; create a new project to use the updated asset.`
      );
    }
  }
}

async function validateWorkspaceAssets({
  organizationId,
  workspaceId,
  config,
  prismaClient = prisma,
}) {
  const references = [
    ...config.scenes.map((scene) => ({
      id: scene.visualAssetId,
      purpose: "visual",
    })),
    ...config.commercials.map((commercial) => ({
      id: commercial.visualAssetId,
      purpose: "commercial",
    })),
    ...(config.musicAssetId
      ? [{ id: config.musicAssetId, purpose: "audio" }]
      : []),
    ...(config.recordedVoiceAssetId
      ? [{ id: config.recordedVoiceAssetId, purpose: "recordedVoice" }]
      : []),
  ].filter((item) => item.id);

  const assetIds = [...new Set(references.map((item) => item.id))];

  if (assetIds.length === 0) return;

  const assets = await prismaClient.mediaAsset.findMany({
    where: {
      id: { in: assetIds },
      organizationId,
      workspaceId,
      status: "AVAILABLE",
    },
    select: {
      id: true,
      mimeType: true,
    },
  });

  const assetMap = new Map(assets.map((asset) => [asset.id, asset]));

  for (const reference of references) {
    const asset = assetMap.get(reference.id);

    if (!asset) {
      throw validationError(
        "A referenced media asset is unavailable or does not belong to this workspace."
      );
    }

    const mimeType = asset.mimeType.toLowerCase();

    if (
      reference.purpose === "visual" &&
      !mimeType.startsWith("image/") &&
      !mimeType.startsWith("video/")
    ) {
      throw validationError(
        "A visual scene or commercial asset must be an image or video."
      );
    }

    if (
      reference.purpose === "commercial" &&
      !mimeType.startsWith("video/")
    ) {
      throw validationError(
        "A commercial must use an approved advertisement video asset."
      );
    }

    if (
      reference.purpose === "audio" &&
      !mimeType.startsWith("audio/")
    ) {
      throw validationError(
        "The background music asset must be an audio file."
      );
    }

    if (
      reference.purpose === "recordedVoice" &&
      !["audio/mpeg", "audio/mp4", "audio/wav", "audio/ogg"].includes(mimeType)
    ) {
      throw validationError("The recorded narration asset must be a supported audio file.");
    }
  }
}

function buildScenesFromContent(script, programmeDurationSeconds, visualAssetIds) {
  const sourceScript = script.trim()
  const words = sourceScript.split(/\s+/).filter(Boolean)

  if (sourceScript.length > 100_000 || words.length === 0) {
    throw validationError("A non-empty production script under 100,000 characters is required.");
  }

  const chunks = []
  let pendingWords = []

  for (const paragraph of sourceScript.split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean)) {
    const remaining = paragraph.split(/\s+/).filter(Boolean)

    while (remaining.length) {
      pendingWords.push(...remaining.splice(0, 110 - pendingWords.length))
      if (pendingWords.length >= 110) {
        chunks.push(pendingWords.join(" "))
        pendingWords = []
      }
    }

    if (pendingWords.length >= 65) {
      chunks.push(pendingWords.join(" "))
      pendingWords = []
    }
  }

  if (pendingWords.length) chunks.push(pendingWords.join(" "))
  if (!chunks.length || chunks.length > 500 || chunks.length > programmeDurationSeconds) {
    throw validationError("The script cannot be divided into valid production scenes.");
  }

  const totalWords = chunks.reduce(
    (total, chunk) => total + chunk.split(/\s+/).length,
    0
  )

  const scenes = chunks.map((narration, index) => {
    const sceneWords = narration.split(/\s+/).length
    return {
      title: narration.split(/\s+/).slice(0, 8).join(" ").replace(/[.!?,;:]$/, ""),
      description: "",
      narration,
      durationSeconds: Math.max(
        1,
        Math.floor((sceneWords / totalWords) * programmeDurationSeconds)
      ),
      visualAssetId: visualAssetIds[index % Math.max(visualAssetIds.length, 1)] || null,
    };
  });

  const allocatedBeforeLast = scenes
    .slice(0, -1)
    .reduce((total, scene) => total + scene.durationSeconds, 0);
  scenes[scenes.length - 1].durationSeconds =
    programmeDurationSeconds - allocatedBeforeLast;

  if (scenes[scenes.length - 1].durationSeconds < 1) {
    throw validationError("Production scene durations could not be allocated safely.");
  }

  return scenes;
}

async function queueVideoRenderInTransaction({
  tx,
  project,
  organizationId,
  workspaceId,
  userId,
}) {
  const activeJob = await tx.videoRenderJob.findFirst({
    where: {
      projectId: project.id,
      status: {
        in: [
          "QUEUED",
          "CLAIMED",
          "RENDERING",
          "ASSEMBLING",
          "UPLOADING",
        ],
      },
    },
    select: { id: true },
  });

  if (activeJob) {
    const error = new Error("This project already has an active render job.");
    error.statusCode = 409;
    throw error;
  }

  const config = validateProductionVideoConfig(project.config, { commercialPolicy: project.config?.commercialPolicy === "LIVE_NEWS" ? "LIVE_NEWS" : "MACUS" });
  await findApprovedCommercialAssets({
    assetIds: config.commercials.map((commercial) => commercial.visualAssetId),
    organizationId,
    workspaceId,
    prismaClient: tx,
  });
  await validateWorkspaceAssets({
    organizationId,
    workspaceId,
    config,
    prismaClient: tx,
  });

  const segments = buildSegments(config.finalDurationSeconds, config.fps);
  const job = await tx.videoRenderJob.create({
    data: {
      projectId: project.id,
      requestedById: userId,
      programmeDurationSeconds: config.programmeDurationSeconds,
      commercialDurationSeconds: config.commercialDurationSeconds,
      finalDurationSeconds: config.finalDurationSeconds,
      totalSegments: segments.length,
      segments: { create: segments },
    },
    include: {
      segments: { orderBy: { sequence: "asc" } },
    },
  });

  await tx.videoProject.update({
    where: { id: project.id },
    data: { status: "RENDERING" },
  });

  return job;
}

export async function createVideoProject({
  organizationId,
  workspaceId,
  userId,
  title,
  description,
  config,
  prismaClient = prisma,
  assetInspector = inspectStoredCommercialAsset,
}) {
  if (!organizationId || !workspaceId || !userId) {
    throw validationError(
      "Authenticated organisation, workspace and user are required."
    );
  }

  if (typeof title !== "string" || !title.trim()) {
    throw validationError("A project title is required.");
  }

  const validated = await buildSubmittedProductionConfig(config, {
    organizationId,
    workspaceId,
    prismaClient,
    assetInspector,
  });

  await validateWorkspaceAssets({
    organizationId,
    workspaceId,
    config: validated,
    prismaClient,
  });

  return prismaClient.$transaction(async (tx) => {
    await findApprovedCommercialAssets({
      assetIds: validated.commercials.map((commercial) => commercial.visualAssetId),
      organizationId,
      workspaceId,
      prismaClient: tx,
    });
    await validateWorkspaceAssets({
      organizationId,
      workspaceId,
      config: validated,
      prismaClient: tx,
    });

    return tx.videoProject.create({
      data: {
        organizationId,
        workspaceId,
        createdById: userId,
        title: title.trim().slice(0, 200),
        description:
          typeof description === "string"
            ? description.slice(0, 5000)
            : null,
        programmeDurationSeconds:
          validated.programmeDurationSeconds,
        config: validated,
        status: "READY",
      },
    });
  });
}

export async function queueVideoRender({
  projectId,
  organizationId,
  workspaceId,
  userId,
  prismaClient = prisma,
  assetInspector = inspectStoredCommercialAsset,
}) {
  const existingProject = await prismaClient.videoProject.findFirst({
    where: {
      id: projectId,
      organizationId,
      workspaceId,
      status: { not: "ARCHIVED" },
    },
  });

  if (!existingProject) {
    const error = new Error("Video project was not found in this workspace.");
    error.statusCode = 404;
    throw error;
  }

  const existingConfig = validateProductionVideoConfig(existingProject.config, { commercialPolicy: existingProject.config?.commercialPolicy === "LIVE_NEWS" ? "LIVE_NEWS" : "MACUS" });
  await revalidateStoredCommercialAssets(existingConfig, {
    organizationId,
    workspaceId,
    prismaClient,
    assetInspector,
  });

  return prismaClient.$transaction(async (tx) => {
    const project = await tx.videoProject.findFirst({
      where: {
        id: projectId,
        organizationId,
        workspaceId,
        status: { not: "ARCHIVED" },
      },
    });

    if (!project) {
      const error = new Error(
        "Video project was not found in this workspace."
      );
      error.statusCode = 404;
      throw error;
    }

    return queueVideoRenderInTransaction({
      tx,
      project,
      organizationId,
      workspaceId,
      userId,
    });
  });
}

export async function submitContentToProduction({
  contentId,
  organizationId,
  workspaceId,
  userId,
  settings,
  requireApprovedContent = false,
  prismaClient = prisma,
  assetInspector = inspectStoredCommercialAsset,
  recordedVoiceInspector = inspectStoredRecordedVoiceAsset,
}) {
  if (!contentId || !organizationId || !workspaceId || !userId) {
    throw validationError("Content, organisation, workspace and user are required.");
  }
  const authorisedContent = await prismaClient.content.findFirst({
    where: { id: contentId, organizationId, workspaceId },
    select: { id: true },
  });

  if (!authorisedContent) {
    const error = new Error("Draft content was not found in this workspace.");
    error.statusCode = 404;
    throw error;
  }

  const productionSettings = settings && typeof settings === "object"
    ? settings
    : {};
  const programmeDurationSeconds =
    productionSettings.programmeDurationSeconds;
  validateProductionProgrammeDuration(programmeDurationSeconds);

  const priorHandoff = await prismaClient.auditLog.findFirst({
    where: {
      organizationId,
      workspaceId,
      resource: "Content",
      resourceId: contentId,
      action: "CONTENT_PRODUCTION_SUBMITTED",
    },
    orderBy: { createdAt: "desc" },
  });
  const submittedAttachments = priorHandoff
    ? []
    : await prismaClient.contentMediaAttachment.findMany({
        where: { contentId },
        include: { mediaAsset: true },
      });
  const savedAdvertisementIds = submittedAttachments
    .filter((attachment) => attachment.role === "ADVERTISEMENT")
    .map((attachment) => attachment.mediaAssetId);
  if (
    productionSettings.commercialAssetIds !== undefined &&
    !Array.isArray(productionSettings.commercialAssetIds)
  ) {
    throw validationError("Advertisement asset selections must be an array.");
  }
  const requestedAdvertisementIds = Array.isArray(
    productionSettings.commercialAssetIds
  )
    ? productionSettings.commercialAssetIds
    : null;
  if (
    savedAdvertisementIds.length &&
    requestedAdvertisementIds?.length &&
    (
      savedAdvertisementIds.length !== requestedAdvertisementIds.length ||
      savedAdvertisementIds.some((id) => !requestedAdvertisementIds.includes(id))
    )
  ) {
    throw validationError(
      "Selected advertisements do not match the saved draft attachments."
    );
  }
  const commercialAssetIds = savedAdvertisementIds.length
    ? savedAdvertisementIds
    : requestedAdvertisementIds || [];
  const inspectedCommercials = priorHandoff
    ? null
    : await inspectApprovedCommercialAssets({
        assetIds: commercialAssetIds,
        organizationId,
        workspaceId,
        fps: productionSettings.fps ?? 30,
        prismaClient,
        assetInspector,
      });
  const expectedCommercialDurationSeconds =
    productionSettings.commercialDurationSeconds;
  if (
    expectedCommercialDurationSeconds !== undefined &&
    (
      !Number.isFinite(expectedCommercialDurationSeconds) ||
      expectedCommercialDurationSeconds < 0 ||
      expectedCommercialDurationSeconds > 180
    )
  ) {
    throw validationError("Expected commercial runtime must be between 0 and 180 seconds.");
  }

  if (
    expectedCommercialDurationSeconds !== undefined &&
    !priorHandoff
  ) {
    const inspectedCommercialDurationSeconds = inspectedCommercials.reduce(
      (total, asset) => total + asset.durationSeconds,
      0
    );
    if (
      Math.abs(
        inspectedCommercialDurationSeconds - expectedCommercialDurationSeconds
      ) > 0.05
    ) {
      throw validationError(
        "Inspected commercial runtime does not match the verified Live News placement duration."
      );
    }
  }

  const submittedRecordedVoiceAttachments = submittedAttachments.filter(
    (attachment) => attachment.role === "RECORDED_VOICE"
  );
  if (submittedRecordedVoiceAttachments.length > 1) {
    throw validationError("A draft can have only one recorded narration source.");
  }
  const submittedRecordedVoice = submittedRecordedVoiceAttachments[0] || null;
  if (
    submittedRecordedVoice &&
    (
      !submittedRecordedVoice.mediaAsset ||
      submittedRecordedVoice.mediaAsset.organizationId !== organizationId ||
      submittedRecordedVoice.mediaAsset.workspaceId !== workspaceId ||
      submittedRecordedVoice.mediaAsset.status !== "AVAILABLE"
    )
  ) {
    throw validationError(
      "The recorded narration asset is unavailable or outside this workspace."
    );
  }
  const inspectedRecordedVoice = submittedRecordedVoice
    ? await recordedVoiceInspector(submittedRecordedVoice.mediaAsset)
    : null;

  return prismaClient.$transaction(async (tx) => {
    const lockedContent = await tx.$queryRaw`
      SELECT "id"
      FROM "Content"
      WHERE "id" = ${contentId}
        AND "organizationId" = ${organizationId}
        AND "workspaceId" = ${workspaceId}
      FOR UPDATE
    `;

    if (lockedContent.length !== 1) {
      const error = new Error("Draft content was not found in this workspace.");
      error.statusCode = 404;
      throw error;
    }

    const content = await tx.content.findFirst({
      where: { id: contentId, organizationId, workspaceId },
    });

    if (!content) {
      const error = new Error("Draft content was not found in this workspace.");
      error.statusCode = 404;
      throw error;
    }

    const previousHandoff = await tx.auditLog.findFirst({
      where: {
        organizationId,
        workspaceId,
        resource: "Content",
        resourceId: content.id,
        action: "CONTENT_PRODUCTION_SUBMITTED",
      },
      orderBy: { createdAt: "desc" },
    });

    if (previousHandoff) {
      const projectId = previousHandoff.metadata?.projectId;
      const jobId = previousHandoff.metadata?.jobId;
      const project = typeof projectId === "string"
        ? await tx.videoProject.findFirst({
            where: { id: projectId, organizationId, workspaceId },
          })
        : null;
      const job = project && typeof jobId === "string"
        ? await tx.videoRenderJob.findFirst({
            where: { id: jobId, projectId: project.id },
          })
        : null;

      if (!project || !job) {
        const error = new Error(
          "The existing production handoff is incomplete; no duplicate job was created."
        );
        error.statusCode = 409;
        throw error;
      }

      return { project, job, reused: true };
    }

    if (requireApprovedContent ? content.status !== "APPROVED" : content.status !== "DRAFT") {
      throw validationError(
        requireApprovedContent
          ? "Only approved content can be authorised for production."
          : "Only saved drafts can be sent to production."
      );
    }
    if (!["SCRIPT", "VIDEO"].includes(content.type)) {
      throw validationError("Only saved script or video drafts can be sent to production.");
    }
    if (typeof content.body !== "string" || !content.body.trim()) {
      throw validationError("Add a script or production body before sending this draft.");
    }

    const speechSpeed = productionSettings.speechSpeed ?? 1;
    if (typeof speechSpeed !== "number" || !Number.isFinite(speechSpeed) || speechSpeed <= 0 || speechSpeed > 2) {
      throw validationError("Murivo speech speed must be greater than 0 and no more than 2.");
    }

    const mediaAssets = await tx.mediaAsset.findMany({
      where: { contentId: content.id, organizationId, workspaceId },
      select: {
        id: true,
        mimeType: true,
        status: true,
        organizationId: true,
        workspaceId: true,
        isAdvertisement: true,
      },
    });
    const mediaAttachments = await tx.contentMediaAttachment.findMany({
      where: { contentId: content.id },
      include: {
        mediaAsset: {
          select: {
            id: true,
            organizationId: true,
            workspaceId: true,
            mimeType: true,
            status: true,
            isAdvertisement: true,
            content: {
              select: {
                status: true,
                organizationId: true,
                workspaceId: true,
              },
            },
          },
        },
      },
    });
    const unavailableAsset = mediaAssets.find((asset) => asset.status !== "AVAILABLE");
    if (unavailableAsset) {
      throw validationError("All media attached to this draft must be available before production.");
    }

    const unavailableAttachment = mediaAttachments.find(
      (attachment) =>
        !attachment.mediaAsset ||
        attachment.mediaAsset.status !== "AVAILABLE" ||
        attachment.mediaAsset.organizationId !== organizationId ||
        attachment.mediaAsset.workspaceId !== workspaceId
    );
    if (unavailableAttachment) {
      throw validationError(
        "An attached media asset is unavailable or outside this workspace."
      );
    }

    for (const attachment of mediaAttachments) {
      const asset = attachment.mediaAsset;
      const mimeType = asset.mimeType.toLowerCase();
      if (
        attachment.role === "VISUAL" &&
        (
          (!mimeType.startsWith("image/") && !mimeType.startsWith("video/")) ||
          asset.isAdvertisement
        )
      ) {
        throw validationError("A programme visual attachment has an invalid media type or role.");
      }
      if (
        attachment.role === "RECORDED_VOICE" &&
        !["audio/mpeg", "audio/mp4", "audio/wav", "audio/ogg"].includes(mimeType)
      ) {
        throw validationError("The recorded narration attachment is not a supported audio file.");
      }
      if (
        attachment.role === "ADVERTISEMENT" &&
        (
          !asset.isAdvertisement ||
          !mimeType.startsWith("video/") ||
          asset.content?.status !== "APPROVED" ||
          asset.content?.organizationId !== organizationId ||
          asset.content?.workspaceId !== workspaceId
        )
      ) {
        throw validationError("An advertisement attachment is no longer approved or eligible.");
      }
    }

    const attachedVisuals = mediaAttachments
      .filter((attachment) => attachment.role === "VISUAL")
      .map((attachment) => attachment.mediaAsset);
    const visualAssetIds = [
      ...new Set([
        ...mediaAssets
          .filter((asset) =>
            !asset.isAdvertisement &&
            (asset.mimeType.startsWith("image/") ||
              asset.mimeType.startsWith("video/"))
          )
          .map((asset) => asset.id),
        ...attachedVisuals
          .filter((asset) => !asset.isAdvertisement)
          .map((asset) => asset.id),
      ]),
    ];
    const recordedVoiceAttachments = mediaAttachments.filter(
      (attachment) => attachment.role === "RECORDED_VOICE"
    );
    if (recordedVoiceAttachments.length > 1) {
      throw validationError("A draft can have only one recorded narration source.");
    }
    const recordedVoiceAttachment = recordedVoiceAttachments[0] || null;
    if (
      (recordedVoiceAttachment?.mediaAsset.id || null) !==
      (submittedRecordedVoice?.mediaAsset.id || null)
    ) {
      throw validationError(
        "The recorded narration selection changed during production validation. Save the draft and retry."
      );
    }
    if (
      recordedVoiceAttachment &&
      (
        recordedVoiceAttachment.mediaAsset.mimeType.toLowerCase() !==
          submittedRecordedVoice.mediaAsset.mimeType.toLowerCase() ||
        !inspectedRecordedVoice ||
        Number(recordedVoiceAttachment.durationFrames) !==
          inspectedRecordedVoice.durationFrames ||
        Number(recordedVoiceAttachment.durationSeconds) !==
          inspectedRecordedVoice.durationSeconds ||
        Number(recordedVoiceAttachment.assetSizeBytes) !==
          inspectedRecordedVoice.assetSizeBytes ||
        recordedVoiceAttachment.assetSha256 !== inspectedRecordedVoice.assetSha256
      )
    ) {
      throw validationError(
        "Recorded voice changed after it was attached. Re-attach the verified file before production."
      );
    }
    const commercialAttachmentIds = mediaAttachments
      .filter((attachment) => attachment.role === "ADVERTISEMENT")
      .map((attachment) => attachment.mediaAsset.id);
    const selectedCommercialIds = inspectedCommercials.map((asset) => asset.id);
    if (
      commercialAttachmentIds.length &&
      (
        commercialAttachmentIds.length !== selectedCommercialIds.length ||
        commercialAttachmentIds.some((id) => !selectedCommercialIds.includes(id))
      )
    ) {
      throw validationError(
        "Selected advertisements do not match the saved draft attachments."
      );
    }

    const legacyVisuals = mediaAssets
      .filter((asset) =>
        asset.mimeType.startsWith("image/") || asset.mimeType.startsWith("video/")
      )
      .filter((asset) => !asset.isAdvertisement)
      .map((asset) => asset.id);
    const allVisualAssetIds = [...new Set([...legacyVisuals, ...visualAssetIds])];
    await assertActorAssetsConsent({
      organizationId,
      workspaceId,
      mediaAssetIds: [
        ...allVisualAssetIds,
        ...(recordedVoiceAttachment ? [recordedVoiceAttachment.mediaAsset.id] : []),
      ],
      aiVoiceCloning:
        !recordedVoiceAttachment,
      commercialUse: false,
      requiredActorAssetIds: productionSettings.actorAssetIds,
      prismaClient: tx,
    });
    await assertActorAssetsConsent({
      organizationId,
      workspaceId,
      mediaAssetIds: commercialAttachmentIds,
      commercialUse: true,
      prismaClient: tx,
    });
    const musicAsset = mediaAssets.find(
      (asset) =>
        asset.mimeType.startsWith("audio/") &&
        asset.id !== recordedVoiceAttachment?.mediaAsset.id
    );
    const scenes = buildScenesFromContent(
      content.body,
      programmeDurationSeconds,
      allVisualAssetIds
    );
    await findApprovedCommercialAssets({
      assetIds: inspectedCommercials.map((asset) => asset.id),
      organizationId,
      workspaceId,
      prismaClient: tx,
    });
    const config = validateProductionVideoConfig({
      fps: productionSettings.fps ?? 30,
      resolution: productionSettings.resolution ?? "1080p",
      programmeDurationSeconds,
      scenes,
      commercials: placeCommercialAssets(inspectedCommercials, scenes.length),
      ttsProvider: "murivo",
      language: productionSettings.language ?? "english",
      speaker: productionSettings.speaker ?? 0,
      speechSpeed,
      musicAssetId: musicAsset?.id ?? null,
      recordedVoiceAssetId: recordedVoiceAttachment?.mediaAsset.id ?? null,
      recordedVoiceDurationFrames: recordedVoiceAttachment?.durationFrames ?? null,
      recordedVoiceDurationSeconds:
        recordedVoiceAttachment?.durationSeconds ?? null,
      recordedVoiceAssetSizeBytes: recordedVoiceAttachment
        ? Number(recordedVoiceAttachment.assetSizeBytes)
        : null,
      recordedVoiceAssetSha256: recordedVoiceAttachment?.assetSha256 ?? null,
      script: content.body,
    }, { commercialPolicy: "LIVE_NEWS" });

    await validateWorkspaceAssets({
      organizationId,
      workspaceId,
      config,
      prismaClient: tx,
    });

    const project = await tx.videoProject.create({
      data: {
        organizationId,
        workspaceId,
        createdById: userId,
        title: content.title.slice(0, 200),
        description: content.description?.slice(0, 5000) ?? null,
        programmeDurationSeconds: config.programmeDurationSeconds,
        config: { ...config, sourceContentId: content.id },
        status: "READY",
      },
    });

    const previousAdvertisementIds = mediaAttachments
      .filter((attachment) => attachment.role === "ADVERTISEMENT")
      .map((attachment) => attachment.mediaAsset.id);
    if (
      previousAdvertisementIds.length !== selectedCommercialIds.length ||
      previousAdvertisementIds.some((id) => !selectedCommercialIds.includes(id))
    ) {
      await tx.contentMediaAttachment.deleteMany({
        where: { contentId: content.id, role: "ADVERTISEMENT" },
      });
      if (selectedCommercialIds.length) {
        await tx.contentMediaAttachment.createMany({
          data: selectedCommercialIds.map((mediaAssetId, sortOrder) => ({
            contentId: content.id,
            mediaAssetId,
            role: "ADVERTISEMENT",
            sortOrder,
          })),
        });
      }
    }

    const job = await queueVideoRenderInTransaction({
      tx,
      project,
      organizationId,
      workspaceId,
      userId,
    });

    await tx.auditLog.create({
      data: {
        organizationId,
        workspaceId,
        userId,
        action: "CONTENT_PRODUCTION_SUBMITTED",
        resource: "Content",
        resourceId: content.id,
        metadata: {
          handoffStatus: "SUBMITTED_TO_PRODUCTION",
          projectId: project.id,
          jobId: job.id,
          renderStatus: job.status,
          ...(requireApprovedContent ? {
            approvalType: "PRODUCTION_APPROVAL",
            approvedContentStatus: "APPROVED",
          } : {}),
        },
      },
    });

    return { project, job, reused: false };
  });
}

export async function getContentProductionStatus({
  contentId,
  organizationId,
  workspaceId,
  prismaClient = prisma,
}) {
  const content = await prismaClient.content.findFirst({
    where: { id: contentId, organizationId, workspaceId },
    select: { id: true },
  });
  if (!content) {
    const error = new Error("Content was not found in this workspace.");
    error.statusCode = 404;
    throw error;
  }

  const handoff = await prismaClient.auditLog.findFirst({
    where: {
      organizationId,
      workspaceId,
      resource: "Content",
      resourceId: contentId,
      action: "CONTENT_PRODUCTION_SUBMITTED",
    },
    orderBy: { createdAt: "desc" },
  });

  if (!handoff) return null;

  const { projectId, jobId } = handoff.metadata || {};
  const project = typeof projectId === "string"
    ? await prismaClient.videoProject.findFirst({
        where: { id: projectId, organizationId, workspaceId },
        select: { id: true, title: true, status: true },
      })
    : null;
  const job = project && typeof jobId === "string"
    ? await prismaClient.videoRenderJob.findFirst({
        where: { id: jobId, projectId: project.id },
        select: {
          id: true,
          status: true,
          programmeDurationSeconds: true,
          commercialDurationSeconds: true,
          finalDurationSeconds: true,
          completedSegments: true,
          totalSegments: true,
          errorCode: true,
          errorMessage: true,
          outputMediaAssetId: true,
          createdAt: true,
          updatedAt: true,
          heartbeatAt: true,
          leaseExpiresAt: true,
          attemptCount: true,
          maxAttempts: true,
        },
      })
    : null;

  if (!project || !job) {
    throw new Error("The recorded production handoff could not be resolved.");
  }

  return {
    handoffStatus: handoff.metadata?.handoffStatus || "SUBMITTED_TO_PRODUCTION",
    submittedAt: handoff.createdAt,
    project,
    job,
    progress: job.totalSegments > 0
      ? Math.round((job.completedSegments / job.totalSegments) * 100)
      : 0,
  };
}

export async function getVideoProject({
  projectId,
  organizationId,
  workspaceId,
}) {
  return prisma.videoProject.findFirst({
    where: {
      id: projectId,
      organizationId,
      workspaceId,
    },
    include: {
      renderJobs: {
        orderBy: { createdAt: "desc" },
        take: 10,
        include: {
          segments: {
            orderBy: { sequence: "asc" },
          },
        },
      },
    },
  });
}

export async function getVideoRenderJob({
  jobId,
  organizationId,
  workspaceId,
}) {
  return prisma.videoRenderJob.findFirst({
    where: {
      id: jobId,
      project: {
        organizationId,
        workspaceId,
      },
    },
    include: {
      project: {
        select: {
          id: true,
          title: true,
          organizationId: true,
          workspaceId: true,
        },
      },
      segments: {
        orderBy: { sequence: "asc" },
      },
    },
  });
}

export async function cancelVideoRender({
  jobId,
  organizationId,
  workspaceId,
}) {
  return prisma.$transaction(async (tx) => {
    const job = await tx.videoRenderJob.findFirst({
      where: {
        id: jobId,
        project: { organizationId, workspaceId },
      },
    });

    if (!job) {
      const error = new Error("Render job was not found.");
      error.statusCode = 404;
      throw error;
    }

    if (
      ["COMPLETED", "FAILED", "CANCELLED"].includes(job.status)
    ) {
      const error = new Error(
        `A ${job.status.toLowerCase()} render cannot be cancelled.`
      );
      error.statusCode = 409;
      throw error;
    }

    const result = await tx.videoRenderJob.updateMany({
      where: {
        id: job.id,
        status: {
          in: [
            "QUEUED",
            "CLAIMED",
            "RENDERING",
            "ASSEMBLING",
            "UPLOADING",
          ],
        },
      },
      data: {
        status: "CANCELLED",
        leaseOwner: null,
        leaseExpiresAt: null,
        errorCode: "CANCELLED_BY_USER",
        errorMessage:
          "Render cancelled by an authorised workspace user.",
      },
    });

    if (result.count !== 1) {
      const error = new Error(
        "The render job changed state before cancellation could complete."
      );
      error.statusCode = 409;
      throw error;
    }

    return tx.videoRenderJob.findUnique({
      where: { id: job.id },
    });
  });
}

