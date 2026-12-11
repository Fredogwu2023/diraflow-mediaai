import "dotenv/config";

import { randomUUID, createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  mkdir,
  mkdtemp,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import ffmpegPath from "ffmpeg-static";
import { bundle } from "@remotion/bundler";
import {
  makeCancelSignal,
  renderMedia,
  selectComposition,
  getVideoMetadata,
} from "@remotion/renderer";

import { prisma } from "../lib/prisma.js";
import {
  claimNextVideoRenderJob,
  heartbeatVideoRenderJob,
  recordVideoRenderJobFailure,
  releaseVideoRenderJob,
} from "../services/video-render-lease.service.js";
import {
  downloadStoredObjectToFile,
  uploadStoredFile,
  verifyStoredObject,
} from "../services/storage.service.js";
import {
  allocateNarratedSceneDurations,
  buildVideoTimeline,
  isRenderEligibleAdvertisement,
} from "../services/video.service.js";
import { inspectAudioFile } from "../services/audio-metadata.service.js";
import { completeLinkedNewsEdition } from "../services/live-news.service.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_ROOT = path.resolve(__dirname, "../..");
const PROJECT_ROOT = path.resolve(SERVER_ROOT, "..");const ENTRY_POINT = path.join(
  SERVER_ROOT,
  "src",
  "video",
  "remotion",
  "index.jsx",
);

const WORKER_ID = `${os.hostname()}-${process.pid}-${randomUUID()}`;
const LEASE_SECONDS = Number(process.env.VIDEO_RENDER_LEASE_SECONDS || 120);
const HEARTBEAT_MS = Math.max(10000, Math.floor((LEASE_SECONDS * 1000) / 3));
const POLL_MS = Number(process.env.VIDEO_RENDER_POLL_MS || 5000);
const CONCURRENCY = Number(process.env.VIDEO_RENDER_CONCURRENCY || 2);
const MAX_LOG_MESSAGE = 1200;
const IS_TEST_MODE = process.env.NODE_ENV === "test";
const TEST_PROJECT_ID = process.env.VIDEO_RENDER_TEST_PROJECT_ID || null;
const IS_DEMO_MODE = process.env.VIDEO_RENDER_DEMO_MODE === "true";
const DEMO_PROJECT_ID = process.env.VIDEO_RENDER_DEMO_PROJECT_ID || null;
const DEMO_JOB_ID = process.env.VIDEO_RENDER_DEMO_JOB_ID || null;

let stopping = false;
let activeCancel = null;

class LeaseLostError extends Error {
  constructor(message = "The video render lease is no longer owned by this worker.") {
    super(message);
    this.name = "LeaseLostError";
  }
}

function log(event, details = {}) {
  console.log(JSON.stringify({
    timestamp: new Date().toISOString(),
    workerId: WORKER_ID,
    event,
    ...details,
  }));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function dimensionsForResolution(resolution) {
  const dimensions = {
    "720p": { width: 1280, height: 720 },
    "1080p": { width: 1920, height: 1080 },
    "4k": { width: 3840, height: 2160 },
  };

  const result = dimensions[resolution];

  if (!result) {
    throw new Error(`Unsupported video resolution: ${resolution}`);
  }

  return result;
}

function extensionForAsset(asset) {
  const extension = path.extname(asset.originalFilename || "").toLowerCase();
  if (extension) return extension;

  if (asset.mimeType === "image/png") return ".png";
  if (asset.mimeType === "image/webp") return ".webp";
  if (asset.mimeType === "image/jpeg") return ".jpg";
  if (asset.mimeType === "video/webm") return ".webm";
  if (asset.mimeType.startsWith("video/")) return ".mp4";
  if (asset.mimeType === "audio/mpeg") return ".mp3";
  if (asset.mimeType === "audio/mp4") return ".m4a";
  if (asset.mimeType === "audio/wav") return ".wav";
  if (asset.mimeType === "audio/ogg") return ".ogg";

  return ".bin";
}

async function sha256File(filePath) {
  const hash = createHash("sha256");

  await new Promise((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", resolve);
  });

  return hash.digest("hex");
}

async function assertLease(jobId) {
  const owned = await prisma.videoRenderJob.findFirst({
    where: {
      id: jobId,
      leaseOwner: WORKER_ID,
      leaseExpiresAt: { gt: new Date() },
      status: {
        in: ["CLAIMED", "RENDERING", "ASSEMBLING", "UPLOADING"],
      },
    },
    select: { id: true },
  });

  if (!owned) throw new LeaseLostError();
}

async function setJobStatus(jobId, status, allowedStatuses) {
  await assertLease(jobId);

  const result = await prisma.videoRenderJob.updateMany({
    where: {
      id: jobId,
      leaseOwner: WORKER_ID,
      leaseExpiresAt: { gt: new Date() },
      status: { in: allowedStatuses },
    },
    data: { status },
  });

  if (result.count !== 1) throw new LeaseLostError();
}

function startHeartbeat(jobId) {
  let heartbeatRunning = false;
  let leaseLost = false;

  const timer = setInterval(async () => {
    if (heartbeatRunning || leaseLost) return;

    heartbeatRunning = true;

    try {
      const renewed = await heartbeatVideoRenderJob({
        jobId,
        workerId: WORKER_ID,
        leaseSeconds: LEASE_SECONDS,
      });

      if (!renewed) {
        leaseLost = true;
        activeCancel?.();
        log("lease_lost", { jobId });
      } else if (IS_TEST_MODE) {
        log("heartbeat_renewed", { jobId, heartbeatAt: new Date().toISOString() });
      }
    } catch (error) {
      leaseLost = true;
      activeCancel?.();
      log("heartbeat_error", {
        jobId,
        message: String(error?.message || error).slice(0, MAX_LOG_MESSAGE),
      });
    } finally {
      heartbeatRunning = false;
    }
  }, HEARTBEAT_MS);

  timer.unref?.();

  return {
    stop: () => clearInterval(timer),
    isLost: () => leaseLost,
  };
}

async function prepareAssets(project, publicDir) {
  let config = project.config || {};
  const fps = config.fps || 30;
  let sourceTimeline = Array.isArray(config.timeline)
    ? config.timeline
    : buildVideoTimeline(config).timeline;
  const hasRecordedVoice = config.narrationSource === "RECORDED_VOICE";
  if (hasRecordedVoice !== Boolean(config.recordedVoiceAssetId)) {
    throw new Error("Recorded narration configuration is incomplete.");
  }
  const narrationPaths = hasRecordedVoice
    ? new Map()
    : await generateMurivoNarration(
        config,
        sourceTimeline,
        publicDir,
        project.id,
      );
  if (!hasRecordedVoice) {
    const sceneItems = sourceTimeline.filter((item) => item.type === "SCENE");
    if (sceneItems.length !== config.scenes.length) {
      throw new Error("Generated narration does not match the programme scene plan.");
    }

    const measuredDurations = [];
    for (const item of sceneItems) {
      const narrationPath = narrationPaths.get(item.sceneIndex);
      if (!narrationPath) {
        throw new Error(`Murivo did not return narration for scene ${item.sceneIndex}.`);
      }
      const metadata = inspectAudioFile(path.join(publicDir, narrationPath));
      measuredDurations.push(metadata.durationInSeconds);
    }

    const measuredSceneDurations = allocateNarratedSceneDurations(
      measuredDurations,
      fps,
      config.programmeDurationSeconds,
    );
    config = {
      ...config,
      scenes: config.scenes.map((scene, index) => ({
        ...scene,
        durationSeconds: measuredSceneDurations[index],
      })),
    };
    const rebuiltTimeline = buildVideoTimeline(config);
    if (Math.abs(rebuiltTimeline.totalFrames - config.finalDurationFrames) > 1) {
      throw new Error(
        "Measured narration and advertisement runtime do not match the planned final duration.",
      );
    }
    sourceTimeline = rebuiltTimeline.timeline;
  }
  const assetIds = new Set();
  if (config.recordedVoiceAssetId) assetIds.add(config.recordedVoiceAssetId);

  for (const item of sourceTimeline) {
    const assetId =
      item.scene?.visualAssetId ||
      item.commercial?.visualAssetId ||
      item.visualAssetId;

    if (
    item.type === "COMMERCIAL" &&
    (!assetId ||
      !item.commercial?.assetSha256 ||
      !Number.isSafeInteger(item.commercial?.durationFrames))
    ) {
    throw new Error("A commercial timeline entry has no verified advertisement asset.");
    }

    if (assetId) assetIds.add(assetId);
  }


async function generateMurivoNarration(config, sourceTimeline, publicDir, projectId) {
  if (config.narrationSource === "RECORDED_VOICE") return new Map();

  const scenes = sourceTimeline.flatMap((item, index) => {
    if (item.type !== "SCENE") return [];

    const scene = item.scene || item;
    const narration =
      typeof scene.narration === "string"
        ? scene.narration.trim()
        : "";

    if (!narration) return [];

    const sceneIndex = Number.isInteger(item.sceneIndex)
      ? item.sceneIndex
      : index + 1;
    const seed = createHash("sha256")
      .update(`${projectId}:${sceneIndex}`)
      .digest()
      .readUInt32LE(0);

    return [{
      sceneIndex,
      seed,
      narration,
    }];
  });

  if (scenes.length === 0) return new Map();

  if ((config.ttsProvider || "murivo") !== "murivo") {
    throw new Error("Long-video narration requires the Murivo provider.");
  }

  const pythonPath =
    process.env.MURIVO_PYTHON ||
    path.join(
      PROJECT_ROOT,
      process.platform === "win32"
        ? ".venv-tts/Scripts/python.exe"
        : ".venv-tts/bin/python",
    );

  const bridgePath = path.join(
    PROJECT_ROOT,
    "models",
    "murivo",
    "render_narration.py",
  );

  const narrationDirectory = path.join(
    publicDir,
    "assets",
    "narration",
  );

  await mkdir(narrationDirectory, { recursive: true });

  const inputPath = path.join(
    path.dirname(publicDir),
    "murivo-narration-input.json",
  );

  await writeFile(
    inputPath,
    JSON.stringify({
      language: config.language || "english",
      speaker: config.speaker ?? 0,
      speechSpeed: config.speechSpeed,
      scenes,
    }),
    "utf8",
  );

  const child = spawn(
    pythonPath,
    [
      bridgePath,
      "--input",
      inputPath,
      "--output-dir",
      narrationDirectory,
    ],
    {
      cwd: PROJECT_ROOT,
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONUTF8: "1",
      },
    },
  );

  let stdout = "";
  let stderr = "";

  child.stdout.on("data", (chunk) => {
    stdout = (stdout + chunk.toString()).slice(-1000000);
  });

  child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk.toString()).slice(-12000);
  });

  await new Promise((resolve, reject) => {
    child.on("error", reject);

    child.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(
          new Error(
            `Murivo narration failed (${code}): ${stderr || stdout}`,
          ),
        );
      }
    });
  });

  const manifestLine = stdout
    .trim()
    .split(/\r?\n/)
    .reverse()
    .find((line) => line.trim().startsWith("{") && line.includes('"scenes"'));

  if (!manifestLine) {
    throw new Error("Murivo did not return a valid narration manifest.");
  }

  const manifest = JSON.parse(manifestLine);

  if (!Array.isArray(manifest.scenes)) {
    throw new Error("Murivo narration manifest has no scenes array.");
  }

  return new Map(
    manifest.scenes.map((entry) => [
      entry.sceneIndex,
      `assets/narration/scene-${String(entry.sceneIndex).padStart(4, "0")}.wav`,
    ]),
  );
}

  if (config.musicAssetId) assetIds.add(config.musicAssetId);

  const assets = assetIds.size
    ? await prisma.mediaAsset.findMany({
        where: {
          id: { in: [...assetIds] },
          organizationId: project.organizationId,
          workspaceId: project.workspaceId,
          status: "AVAILABLE",
        },
        include: {
          content: {
            select: {
              status: true,
              organizationId: true,
              workspaceId: true,
            },
          },
        },
      })
    : [];

  const assetMap = new Map(assets.map((asset) => [asset.id, asset]));

  if (assetMap.size !== assetIds.size) {
    throw new Error(
      "One or more project media assets are unavailable or outside this workspace.",
    );
  }

  for (const item of sourceTimeline) {
    if (item.type !== "COMMERCIAL") continue;
    const commercial = item.commercial;
    const asset = assetMap.get(commercial?.visualAssetId);

    if (!isRenderEligibleAdvertisement(asset, project)) {
      throw new Error("A commercial advertisement is no longer approved or available.");
    }
  }

  const assetDirectory = path.join(publicDir, "assets");
  await mkdir(assetDirectory, { recursive: true });

  const localPaths = new Map();

  for (const asset of assets) {
    const filename = `${asset.id}${extensionForAsset(asset)}`;
    const filePath = path.join(assetDirectory, filename);

    if (
      asset.mimeType.startsWith("video/") ||
      asset.id === config.recordedVoiceAssetId
    ) {
      await verifyStoredObject({
        key: asset.storageKey,
        expectedSize: Number(asset.sizeBytes),
        expectedContentType: asset.mimeType,
      });
    }

    const downloaded = await downloadStoredObjectToFile({
      key: asset.storageKey,
      filePath,
    });

    if (
      downloaded.sizeBytes !== Number(asset.sizeBytes) ||
      (downloaded.contentType && downloaded.contentType !== asset.mimeType)
    ) {
      throw new Error("A project media file does not match its stored metadata.");
    }

    if (asset.id === config.recordedVoiceAssetId) {
      if (
        !asset.mimeType.toLowerCase().startsWith("audio/") ||
        downloaded.sizeBytes !== config.recordedVoiceAssetSizeBytes ||
        await sha256File(filePath) !== config.recordedVoiceAssetSha256
      ) {
        throw new Error("The selected recorded narration file changed after production submission.");
      }

      const metadata = inspectAudioFile(filePath);
      if (
        !metadata.audioCodec ||
        !Number.isFinite(metadata.durationInSeconds) ||
        Math.ceil(metadata.durationInSeconds * 30) !==
          config.recordedVoiceDurationFrames
      ) {
        throw new Error("The selected recorded narration is invalid or its duration changed.");
      }
    }

    const commercialEntry = sourceTimeline.find(
      (item) =>
        item.type === "COMMERCIAL" &&
        item.commercial?.visualAssetId === asset.id
    );
    const commercial = commercialEntry?.commercial;
    if (commercial) {
      const actualHash = await sha256File(filePath);
      if (
        actualHash !== commercial.assetSha256 ||
        downloaded.sizeBytes !== commercial.assetSizeBytes
      ) {
        throw new Error("A selected advertisement file changed after project creation.");
      }

      const metadata = await getVideoMetadata(filePath);
      if (
        !Number.isFinite(metadata.durationInSeconds) ||
        Math.ceil(metadata.durationInSeconds * fps) !== commercial.durationFrames
      ) {
        throw new Error("A selected advertisement has an invalid or changed duration.");
      }

      try {
        inspectAudioFile(filePath);
      } catch (error) {
        throw new Error(
          "A selected advertisement must contain a readable audio track.",
          { cause: error }
        );
      }
    }

    localPaths.set(asset.id, {
      assetPath: `assets/${filename}`,
      mimeType: asset.mimeType,
    });
  }

  const timeline = sourceTimeline.map((item, index) => {
    const source =
      item.scene ||
      item.commercial ||
      item;

    const assetId = source.visualAssetId || item.visualAssetId || null;
    const localAsset = assetId ? localPaths.get(assetId) : null;

    return {
      id: `${item.type || "ITEM"}-${index}`,
      type: item.type,
      startFrame: item.startFrame,
      durationFrames: item.durationFrames,
      title: source.title || "",
      description: source.description || "",
      assetPath: localAsset?.assetPath || null,
      recordedVoicePath:
        item.type === "SCENE" && hasRecordedVoice
          ? localPaths.get(config.recordedVoiceAssetId)?.assetPath || null
          : null,
      narrationStartFrame: item.narrationStartFrame ?? 0,
      narrationPath: item.type === "SCENE" ? narrationPaths.get(item.sceneIndex) || null : null,
      mediaType: localAsset?.mimeType?.startsWith("video/")
        ? "video"
        : "image",
    };
  });

  if (hasRecordedVoice && !localPaths.get(config.recordedVoiceAssetId)) {
    throw new Error("The selected recorded narration asset could not be prepared.");
  }

  let musicPath = null;

  if (config.musicAssetId) {
    const music = localPaths.get(config.musicAssetId);

    if (!music || !music.mimeType.startsWith("audio/")) {
      throw new Error("The configured background music asset is not audio.");
    }

    musicPath = music.assetPath;
  }

  const silencePath = "assets/render-silence.wav";
  const durationFrames = Number.isSafeInteger(config.finalDurationFrames)
    ? config.finalDurationFrames
    : Math.round(config.finalDurationSeconds * fps);
  if (!Number.isSafeInteger(durationFrames) || durationFrames < 1) {
    throw new Error("Cannot create the silent audio track for an invalid duration.");
  }
  await runFfmpeg([
    "-y",
    "-f", "lavfi",
    "-i", "anullsrc=channel_layout=stereo:sample_rate=48000",
    "-t", String(durationFrames / fps + 1),
    "-c:a", "pcm_s16le",
    path.join(publicDir, ...silencePath.split("/")),
  ]);

  return {
    timeline,
    musicPath,
    silencePath,
    musicVolume: Number.isFinite(config.musicVolume)
      ? Math.min(1, Math.max(0, config.musicVolume))
      : 0.2,
  };
}

async function renderBundle(publicDir) {
  return bundle({
    entryPoint: ENTRY_POINT,
    publicDir,
    rootDir: SERVER_ROOT,
  });
}

async function checkpointIsValid(segment) {
  if (
    segment.status !== "COMPLETED" ||
    !segment.outputStorageKey ||
    !segment.outputSizeBytes
  ) {
    return false;
  }

  try {
    await verifyStoredObject({
      key: segment.outputStorageKey,
      expectedSize: Number(segment.outputSizeBytes),
      expectedContentType: "video/mp4",
    });

    return true;
  } catch {
    return false;
  }
}

async function markSegmentPending(segment) {
  await prisma.videoRenderSegment.updateMany({
    where: {
      id: segment.id,
      renderJobId: segment.renderJobId,
      status: "COMPLETED",
    },
    data: {
      status: "PENDING",
      outputStorageKey: null,
      outputSizeBytes: null,
      outputSha256: null,
      checkpoint: null,
      errorMessage: null,
      completedAt: null,
    },
  });
}

async function renderOneSegment({
  job,
  segment,
  serveUrl,
  composition,
  inputProps,
  workDir,
  lease,
}) {
  await assertLease(job.id);

  const outputPath = path.join(
    workDir,
    `segment-${String(segment.sequence).padStart(4, "0")}.mp4`,
  );

  const started = await prisma.videoRenderSegment.updateMany({
    where: {
      id: segment.id,
      renderJobId: job.id,
      status: "PENDING",
    },
    data: {
      status: "RENDERING",
      attemptCount: { increment: 1 },
      startedAt: new Date(),
      errorMessage: null,
    },
  });

  if (started.count !== 1) {
    throw new Error(`Could not claim segment ${segment.sequence}.`);
  }

  const cancellation = makeCancelSignal();
  activeCancel = cancellation.cancel;

  try {
    await renderMedia({
      composition,
      serveUrl,
      codec: "h264",
      audioCodec: "aac",
      outputLocation: outputPath,
      inputProps,
      frameRange: [segment.startFrame, segment.endFrame],
      concurrency: CONCURRENCY,
      cancelSignal: cancellation.cancelSignal,
      logLevel: "warn",
      isProduction: false,
    });

    if (lease.isLost()) throw new LeaseLostError();
    await assertLease(job.id);

    const fileInfo = await stat(outputPath);
    if (!fileInfo.size) throw new Error("Remotion produced an empty segment.");

    const sha256 = await sha256File(outputPath);
    const key =
      `org/${job.project.organizationId}` +
      `/workspace/${job.project.workspaceId}` +
      `/video-renders/${job.id}/segments/` +
      `segment-${String(segment.sequence).padStart(4, "0")}.mp4`;

    await uploadStoredFile({
      key,
      filePath: outputPath,
      contentType: "video/mp4",
    });

    await verifyStoredObject({
      key,
      expectedSize: fileInfo.size,
      expectedContentType: "video/mp4",
    });

    if (lease.isLost()) throw new LeaseLostError();
    await assertLease(job.id);

    await prisma.$transaction(async (tx) => {
      const ownership = await tx.videoRenderJob.findFirst({
        where: {
          id: job.id,
          leaseOwner: WORKER_ID,
          leaseExpiresAt: { gt: new Date() },
          status: "RENDERING",
        },
        select: { id: true },
      });

      if (!ownership) throw new LeaseLostError();

      const saved = await tx.videoRenderSegment.updateMany({
        where: {
          id: segment.id,
          renderJobId: job.id,
          status: "RENDERING",
        },
        data: {
          status: "COMPLETED",
          outputStorageKey: key,
          outputSizeBytes: BigInt(fileInfo.size),
          outputSha256: sha256,
          checkpoint: {
            storageKey: key,
            sizeBytes: fileInfo.size,
            sha256,
            startFrame: segment.startFrame,
            endFrame: segment.endFrame,
          },
          completedAt: new Date(),
        },
      });

      if (saved.count !== 1) {
        throw new Error(`Could not persist segment ${segment.sequence} checkpoint.`);
      }

      const completedCount = await tx.videoRenderSegment.count({
        where: {
          renderJobId: job.id,
          status: "COMPLETED",
        },
      });

      const progress = await tx.videoRenderJob.updateMany({
        where: {
          id: job.id,
          leaseOwner: WORKER_ID,
          leaseExpiresAt: { gt: new Date() },
          status: "RENDERING",
        },
        data: { completedSegments: completedCount },
      });

      if (progress.count !== 1) {
        throw new LeaseLostError();
      }
    });

    log("segment_completed", {
      jobId: job.id,
      sequence: segment.sequence,
      startFrame: segment.startFrame,
      endFrame: segment.endFrame,
      sizeBytes: fileInfo.size,
      sha256,
    });
  } finally {
    activeCancel = null;
  }
}

function runFfmpeg(args) {
  if (!ffmpegPath) throw new Error("ffmpeg-static did not provide an executable.");

  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, {
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
    });

    let stderr = "";

    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-12000);
    });

    child.on("error", reject);

    child.on("close", (code) => {
      if (code === 0) return resolve();

      reject(new Error(
        `FFmpeg exited with code ${code}: ${stderr.slice(-MAX_LOG_MESSAGE)}`,
      ));
    });
  });
}

function concatEscape(filePath) {
  return filePath.replace(/\\/g, "/").replace(/'/g, "'\\''");
}

async function assembleSegments(job, segments, workDir) {
  const localSegments = [];

  for (const segment of segments) {
    const localPath = path.join(
      workDir,
      `assembly-${String(segment.sequence).padStart(4, "0")}.mp4`,
    );

    await downloadStoredObjectToFile({
      key: segment.outputStorageKey,
      filePath: localPath,
    });

    const fileInfo = await stat(localPath);

    if (fileInfo.size !== Number(segment.outputSizeBytes)) {
      throw new Error(`Downloaded segment ${segment.sequence} has an invalid size.`);
    }

    const sha256 = await sha256File(localPath);

    if (segment.outputSha256 && sha256 !== segment.outputSha256) {
      throw new Error(`Downloaded segment ${segment.sequence} failed SHA-256 verification.`);
    }

    localSegments.push(localPath);
  }

  const listPath = path.join(workDir, "segments.txt");
  const listContent = localSegments
    .map((filePath) => `file '${concatEscape(filePath)}'`)
    .join("\n");

  await writeFile(listPath, listContent, "utf8");

  const outputPath = path.join(workDir, "final.mp4");

  await runFfmpeg([
    "-y",
    "-f", "concat",
    "-safe", "0",
    "-i", listPath,
    "-c", "copy",
    "-movflags", "+faststart",
    outputPath,
  ]);

  const outputInfo = await stat(outputPath);

  if (!outputInfo.size) throw new Error("Final MP4 assembly produced an empty file.");

  const metadata = await getVideoMetadata(outputPath);
  const expectedDuration = job.finalDurationSeconds;
  const fps = job.project.config.fps || 30;
  const tolerance = Math.max(0.15, 2 / fps);

  if (
    !Number.isFinite(metadata.durationInSeconds) ||
    Math.abs(metadata.durationInSeconds - expectedDuration) > tolerance
  ) {
    throw new Error(
      `Final video duration mismatch. Expected ${expectedDuration}s; ` +
      `received ${metadata.durationInSeconds}s.`,
    );
  }

  if (
    metadata.width !== dimensionsForResolution(job.project.config.resolution || "1080p").width ||
    metadata.height !== dimensionsForResolution(job.project.config.resolution || "1080p").height
  ) {
    throw new Error("Final MP4 dimensions do not match the project resolution.");
  }

  return {
    outputPath,
    sizeBytes: outputInfo.size,
    sha256: await sha256File(outputPath),
    metadata,
  };
}

async function registerFinalAsset(job, finalVideo) {
  await assertLease(job.id);

  const outputKey =
    `org/${job.project.organizationId}` +
    `/workspace/${job.project.workspaceId}` +
    `/video-renders/${job.id}/final.mp4`;

  await uploadStoredFile({
    key: outputKey,
    filePath: finalVideo.outputPath,
    contentType: "video/mp4",
  });

  await verifyStoredObject({
    key: outputKey,
    expectedSize: finalVideo.sizeBytes,
    expectedContentType: "video/mp4",
  });

  if (await prisma.videoRenderJob.findFirst({
    where: {
      id: job.id,
      leaseOwner: WORKER_ID,
      leaseExpiresAt: { gt: new Date() },
      status: "UPLOADING",
    },
    select: { id: true },
  }) === null) {
    throw new LeaseLostError();
  }

  return prisma.$transaction(async (tx) => {
    const owned = await tx.videoRenderJob.findFirst({
      where: {
        id: job.id,
        leaseOwner: WORKER_ID,
        leaseExpiresAt: { gt: new Date() },
        status: "UPLOADING",
      },
      select: { id: true },
    });

    if (!owned) throw new LeaseLostError();

    let asset = await tx.mediaAsset.findUnique({
      where: { storageKey: outputKey },
    });

    if (!asset) {
      asset = await tx.mediaAsset.create({
        data: {
          organizationId: job.project.organizationId,
          workspaceId: job.project.workspaceId,
          uploadedById: job.requestedById,
          storageKey: outputKey,
          originalFilename: `${job.project.title || "DiraFlow-video"}.mp4`,
          mimeType: "video/mp4",
          sizeBytes: BigInt(finalVideo.sizeBytes),
          status: "AVAILABLE",
        },
      });
    }

    const completed = await tx.videoRenderJob.updateMany({
      where: {
        id: job.id,
        leaseOwner: WORKER_ID,
        leaseExpiresAt: { gt: new Date() },
        status: "UPLOADING",
      },
      data: {
        status: "COMPLETED",
        outputStorageKey: outputKey,
        outputSizeBytes: BigInt(finalVideo.sizeBytes),
        outputSha256: finalVideo.sha256,
        outputMediaAssetId: asset.id,
        completedAt: new Date(),
        leaseOwner: null,
        leaseExpiresAt: null,
        heartbeatAt: null,
        errorCode: null,
        errorMessage: null,
      },
    });

    if (completed.count !== 1) throw new LeaseLostError();

    await tx.videoProject.update({
      where: { id: job.projectId },
      data: { status: "COMPLETED" },
    });

    await completeLinkedNewsEdition({ job, asset, finalVideo, prismaClient: tx });

    return asset;
  });
}

async function processJob(job) {
  const lease = startHeartbeat(job.id);
  const workDir = await mkdtemp(path.join(os.tmpdir(), "diraflow-video-"));

  try {
    await assertLease(job.id);

    const config = job.project.config || {};
    const fps = config.fps || 30;
    const resolution = config.resolution || "1080p";
    const { width, height } = dimensionsForResolution(resolution);
    const totalFrames = Number.isSafeInteger(config.finalDurationFrames)
      ? config.finalDurationFrames
      : Math.round(job.finalDurationSeconds * fps);

    if (
      !Number.isSafeInteger(totalFrames) ||
      totalFrames < 1 ||
      Math.abs(totalFrames / fps - job.finalDurationSeconds) > 1 / fps
    ) {
      throw new Error("Invalid final frame count in render job.");
    }

    const status = await prisma.videoRenderJob.updateMany({
      where: {
        id: job.id,
        leaseOwner: WORKER_ID,
        leaseExpiresAt: { gt: new Date() },
        status: "CLAIMED",
      },
      data: { status: "RENDERING" },
    });

    if (status.count !== 1) throw new LeaseLostError();

    await prisma.videoProject.update({
      where: { id: job.projectId },
      data: { status: "RENDERING" },
    });

    const publicDir = path.join(workDir, "public");
    await mkdir(publicDir, { recursive: true });

    const prepared = await prepareAssets(job.project, publicDir);

    const inputProps = {
      ...prepared,
      width,
      height,
      fps,
      durationInFrames: totalFrames,
    };

    const serveUrl = await renderBundle(publicDir);

    const composition = await selectComposition({
      serveUrl,
      id: "DiraFlowLongFormVideo",
      inputProps,
    });

    const segments = [...job.segments].sort((a, b) => a.sequence - b.sequence);

    for (const segment of segments) {
      if (lease.isLost()) throw new LeaseLostError();
      await assertLease(job.id);

      if (await checkpointIsValid(segment)) {
        log("segment_checkpoint_reused", {
          jobId: job.id,
          sequence: segment.sequence,
        });
        continue;
      }

      if (segment.status === "COMPLETED") {
        await markSegmentPending(segment);
      }

      await renderOneSegment({
        job,
        segment: {
          ...segment,
          status: segment.status === "COMPLETED" ? "PENDING" : segment.status,
        },
        serveUrl,
        composition,
        inputProps,
        workDir,
        lease,
      });
    }

    const completedSegments = await prisma.videoRenderSegment.findMany({
      where: {
        renderJobId: job.id,
        status: "COMPLETED",
        outputStorageKey: { not: null },
      },
      orderBy: { sequence: "asc" },
    });

    if (completedSegments.length !== job.totalSegments) {
      throw new Error("Not all video segments have verified checkpoints.");
    }

    await setJobStatus(job.id, "ASSEMBLING", ["RENDERING"]);

    const finalVideo = await assembleSegments(job, completedSegments, workDir);

    await setJobStatus(job.id, "UPLOADING", ["ASSEMBLING"]);

    const asset = await registerFinalAsset(job, finalVideo);

    log("job_completed", {
      jobId: job.id,
      mediaAssetId: asset.id,
      sizeBytes: finalVideo.sizeBytes,
      sha256: finalVideo.sha256,
      durationInSeconds: finalVideo.metadata.durationInSeconds,
    });
  } catch (error) {
    if (!(error instanceof LeaseLostError) && !stopping) {
      const message = String(error?.message || error).slice(0, MAX_LOG_MESSAGE);

      await recordVideoRenderJobFailure({
        jobId: job.id,
        workerId: WORKER_ID,
        errorMessage: message,
      }).catch(() => {});

      log("job_attempt_failed", { jobId: job.id, message });
    } else if (error instanceof LeaseLostError) {
      log("job_abandoned_after_lease_loss", { jobId: job.id });
    } else {
      log("job_interrupted_for_shutdown", { jobId: job.id });
    }

    if (stopping) {
      await releaseVideoRenderJob({
        jobId: job.id,
        workerId: WORKER_ID,
        errorMessage: "Worker shutting down; job released for recovery.",
      }).catch(() => {});
    }

    throw error;
  } finally {
    lease.stop();
    activeCancel = null;
    await rm(workDir, { recursive: true, force: true });
  }
}

async function run() {
  if (IS_TEST_MODE && IS_DEMO_MODE) {
    throw new Error("Test mode and Macus demo mode cannot run together.");
  }

  if (IS_DEMO_MODE) {
    if (!DEMO_PROJECT_ID) {
      throw new Error("Macus demo mode requires VIDEO_RENDER_DEMO_PROJECT_ID.");
    }

    const databaseRows = await prisma.$queryRaw`
      SELECT current_database() AS name, host(inet_server_addr()) AS address
    `;
    if (
      databaseRows[0]?.name !== "diraflow_mediaai" ||
      !["127.0.0.1", "::1"].includes(databaseRows[0]?.address)
    ) {
      throw new Error(
        `Macus demo worker refused database ${databaseRows[0]?.name || "unknown"} ` +
        `at ${databaseRows[0]?.address || "unknown host"}.`
      );
    }

    const demoProject = await prisma.videoProject.findUnique({
      where: { id: DEMO_PROJECT_ID },
      select: { id: true, title: true, status: true },
    });
    if (!demoProject) {
      throw new Error(`Macus demo project ${DEMO_PROJECT_ID} was not found.`);
    }

    if (!DEMO_JOB_ID) {
      throw new Error("Macus demo mode requires VIDEO_RENDER_DEMO_JOB_ID.");
    }

    const demoJob = await prisma.videoRenderJob.findUnique({
      where: { id: DEMO_JOB_ID },
      select: { id: true, projectId: true, status: true, leaseExpiresAt: true, attemptCount: true, maxAttempts: true },
    });
    if (!demoJob || demoJob.projectId !== DEMO_PROJECT_ID) {
      throw new Error("Macus demo job was not found in the selected demo project.");
    }
    const demoJobEligible = demoJob.status === "QUEUED" || (
      ["CLAIMED", "RENDERING", "ASSEMBLING", "UPLOADING"].includes(demoJob.status) &&
      demoJob.leaseExpiresAt && demoJob.leaseExpiresAt <= new Date()
    );
    if (!demoJobEligible || demoJob.attemptCount >= demoJob.maxAttempts) {
      throw new Error(`Macus demo job ${DEMO_JOB_ID} is not eligible for claiming.`);
    }
    log("demo_job_verified", { jobId: demoJob.id, projectId: demoJob.projectId, status: demoJob.status });

    log("demo_project_verified", {
      projectId: demoProject.id,
      title: demoProject.title,
      status: demoProject.status,
    });
  }
  if (IS_TEST_MODE) {
    if (!TEST_PROJECT_ID) {
      throw new Error("Test worker requires VIDEO_RENDER_TEST_PROJECT_ID.");
    }

    const databaseRows = await prisma.$queryRaw`
      SELECT current_database() AS name, host(inet_server_addr()) AS address
    `;
    if (
      databaseRows[0]?.name !== "diraflow_mediaai_concurrency_test" ||
      !["127.0.0.1", "::1"].includes(databaseRows[0]?.address)
    ) {
      throw new Error(
        `Test worker refused database ${databaseRows[0]?.name || "unknown"} ` +
        `at ${databaseRows[0]?.address || "unknown host"}.`
      );
    }
  }

  log("worker_started", {
    leaseSeconds: LEASE_SECONDS,
    pollMs: POLL_MS,
    concurrency: CONCURRENCY,
  });

  while (!stopping) {
    let job = null;

    try {
      job = await claimNextVideoRenderJob({
        workerId: WORKER_ID,
        leaseSeconds: LEASE_SECONDS,
        ...(IS_TEST_MODE ? { projectId: TEST_PROJECT_ID } : {}),
        ...(IS_DEMO_MODE ? { projectId: DEMO_PROJECT_ID, jobId: DEMO_JOB_ID } : {}),
      });

      if (!job) {
        if (process.argv.includes("--once")) break;
        await sleep(POLL_MS);
        continue;
      }

      log("job_claimed", {
        jobId: job.id,
        projectId: job.projectId,
        attemptCount: job.attemptCount,
        totalSegments: job.totalSegments,
      });

      await processJob(job);
    } catch (error) {
      log("worker_cycle_error", {
        jobId: job?.id || null,
        message: String(error?.message || error).slice(0, MAX_LOG_MESSAGE),
      });

      if (process.argv.includes("--once")) break;
      if (!stopping) await sleep(POLL_MS);
    }

    if (process.argv.includes("--once")) break;
  }

  log("worker_stopped");
}

process.on("SIGINT", () => {
  stopping = true;
  activeCancel?.();
});

process.on("SIGTERM", () => {
  stopping = true;
  activeCancel?.();
});

run()
  .catch((error) => {
    log("worker_fatal", {
      message: String(error?.stack || error).slice(0, MAX_LOG_MESSAGE),
    });
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });


