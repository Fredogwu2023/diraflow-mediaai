import "dotenv/config";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  rm,
  stat,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (!process.argv.includes("--isolated-short-render-test")) {
  throw new Error(
    "Refusing to run without --isolated-short-render-test."
  );
}

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is required to locate the local test database.");
}

const databaseUrl = new URL(process.env.DATABASE_URL);
databaseUrl.pathname = "/diraflow_mediaai_concurrency_test";
process.env.DATABASE_URL = databaseUrl.toString();
process.env.MEDIA_STORAGE_MODE = "local";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(__dirname, "..");
const ffmpegPath = (await import("ffmpeg-static")).default;
const {
  bundle,
} = await import("@remotion/bundler");
const {
  getVideoMetadata,
  renderMedia,
  selectComposition,
} = await import("@remotion/renderer");
const { prisma } = await import("../src/lib/prisma.js");
const {
  uploadStoredFile,
} = await import("../src/services/storage.service.js");
const {
  buildSegments,
  buildVideoTimeline,
} = await import("../src/services/video.service.js");

const runId = randomUUID();
const storageRoot = await mkdtemp(
  path.join(os.tmpdir(), "diraflow-short-render-storage-")
);
process.env.MEDIA_STORAGE_ROOT = storageRoot;

const fixtureRoot = await mkdtemp(
  path.join(os.tmpdir(), "diraflow-short-render-fixture-")
);
const workerPath = path.join(SERVER_ROOT, "src", "workers", "video-render.worker.js");
const entryPoint = path.join(
  SERVER_ROOT,
  "src",
  "video",
  "remotion",
  "index.jsx"
);
const createdJobIds = [];
let organizationId;
let workspaceId;
let userId;
let verifiedTestDatabase = false;

function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function runFfmpeg(args, { encoding = "utf8", maxBuffer = 1024 * 1024 } = {}) {
  const result = spawnSync(ffmpegPath, args, {
    encoding,
    maxBuffer,
    windowsHide: true,
  });

  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `FFmpeg failed: ${String(result.stderr || "").slice(-3000)}`
    );
  }

  return result;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function createSyntheticAssets() {
  const bluePath = path.join(fixtureRoot, "programme-blue.png");
  const greenPath = path.join(fixtureRoot, "programme-green.png");
  const advertPath = path.join(fixtureRoot, "advert-red.mp4");

  runFfmpeg([
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "color=c=blue:s=320x180",
    "-frames:v", "1", bluePath,
  ]);
  runFfmpeg([
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "color=c=green:s=320x180",
    "-frames:v", "1", greenPath,
  ]);
  runFfmpeg([
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "color=c=red:s=320x180:r=30:d=1.2",
    "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=1.2",
    "-shortest", "-t", "1.2", "-c:v", "libx264", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", advertPath,
  ]);

  return { bluePath, greenPath, advertPath };
}

async function createStoredAsset({
  filePath,
  filename,
  mimeType,
  isAdvertisement = false,
  contentId,
}) {
  const storageKey =
    `org/${organizationId}/workspace/${workspaceId}/short-render/${runId}/${filename}`;
  const upload = await uploadStoredFile({
    key: storageKey,
    filePath,
    contentType: mimeType,
  });

  return prisma.mediaAsset.create({
    data: {
      organizationId,
      workspaceId,
      contentId,
      uploadedById: userId,
      storageKey,
      originalFilename: filename,
      mimeType,
      sizeBytes: BigInt(upload.sizeBytes),
      status: "AVAILABLE",
      isAdvertisement,
    },
  });
}

function makeProjectConfig({
  sceneAssets,
  sceneDurationSeconds,
  programmeDurationSeconds,
  advertAsset,
  advertMetadata,
}) {
  const fps = 30;
  const scenes = sceneAssets.map((asset, index) => ({
    title: `Programme ${index + 1}`,
    description: `Synthetic programme scene ${index + 1}`,
    durationSeconds: sceneDurationSeconds,
    visualAssetId: asset.id,
  }));
  const commercials = advertAsset
    ? [{
        commercialIndex: 1,
        afterSceneIndex: 1,
        visualAssetId: advertAsset.id,
        durationFrames: Math.ceil(advertMetadata.durationInSeconds * fps),
        durationSeconds:
          Math.ceil(advertMetadata.durationInSeconds * fps) / fps,
        sourceDurationSeconds: advertMetadata.durationInSeconds,
        assetSizeBytes: Number(advertAsset.sizeBytes),
        assetSha256: advertMetadata.sha256,
      }]
    : [];
  const config = {
    fps,
    resolution: "720p",
    scenes,
    commercials,
    programmeDurationSeconds,
    commercialDurationFrames: commercials.reduce(
      (total, commercial) => total + commercial.durationFrames,
      0
    ),
    commercialDurationSeconds: commercials.reduce(
      (total, commercial) => total + commercial.durationSeconds,
      0
    ),
    musicAssetId: null,
    musicVolume: 0,
    language: "english",
    ttsProvider: "murivo",
  };
  const built = buildVideoTimeline(config);

  return {
    ...config,
    finalDurationFrames: built.totalFrames,
    finalDurationSeconds: built.finalDurationSeconds,
    totalFrames: built.totalFrames,
    timeline: built.timeline,
  };
}

function remotionInputProps(config) {
  const timeline = config.timeline.map((item, index) => {
    const source = item.scene || item.commercial || item;
    const mediaAssetId = source.visualAssetId;
    const extension = item.type === "COMMERCIAL" ? ".mp4" : ".png";

    return {
      id: `${item.type}-${index}`,
      type: item.type,
      startFrame: item.startFrame,
      durationFrames: item.durationFrames,
      title: source.title || "",
      description: source.description || "",
      assetPath: `assets/${mediaAssetId}${extension}`,
      narrationPath: null,
      mediaType: item.type === "COMMERCIAL" ? "video" : "image",
    };
  });

  return {
    timeline,
    musicPath: null,
    silencePath: "assets/render-silence.wav",
    musicVolume: 0,
    width: 1280,
    height: 720,
    fps: config.fps,
    durationInFrames: config.finalDurationFrames,
  };
}

async function renderSeedCheckpoint(config, assets, outputPath) {
  const publicDir = path.join(fixtureRoot, "seed-public");
  const publicAssetsDir = path.join(publicDir, "assets");
  await mkdir(publicAssetsDir, { recursive: true });
  runFfmpeg([
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=48000",
    "-t", String(config.finalDurationSeconds + 1),
    "-c:a", "pcm_s16le",
    path.join(publicAssetsDir, "render-silence.wav"),
  ]);

  for (const asset of assets) {
    const sourcePath = path.join(storageRoot, ...asset.storageKey.split("/"));
    const extension = asset.mimeType.startsWith("video/") ? ".mp4" : ".png";
    await copyFile(
      sourcePath,
      path.join(publicAssetsDir, `${asset.id}${extension}`)
    );
  }

  const inputProps = remotionInputProps(config);
  const serveUrl = await bundle({
    entryPoint,
    publicDir,
    rootDir: SERVER_ROOT,
  });
  const composition = await selectComposition({
    serveUrl,
    id: "DiraFlowLongFormVideo",
    inputProps,
  });

  await renderMedia({
    composition,
    serveUrl,
    codec: "h264",
    audioCodec: "aac",
    outputLocation: outputPath,
    inputProps,
    frameRange: [0, 1799],
    concurrency: 2,
    logLevel: "warn",
    isProduction: false,
  });
}

async function createRenderFixture({
  title,
  config,
  programmeDurationSeconds,
  seedFirstCheckpoint = false,
  sceneAssets,
  advertAsset,
}) {
  const project = await prisma.videoProject.create({
    data: {
      organizationId,
      workspaceId,
      createdById: userId,
      title: `${title} ${runId}`,
      status: seedFirstCheckpoint ? "RENDERING" : "READY",
      config,
      programmeDurationSeconds,
    },
  });

  const segments = buildSegments(
    config.finalDurationSeconds,
    config.fps
  );
  const job = await prisma.videoRenderJob.create({
    data: {
      projectId: project.id,
      requestedById: userId,
      status: seedFirstCheckpoint ? "CLAIMED" : "QUEUED",
      programmeDurationSeconds,
      commercialDurationSeconds: config.commercialDurationSeconds,
      finalDurationSeconds: config.finalDurationSeconds,
      totalSegments: segments.length,
      completedSegments: 0,
      attemptCount: seedFirstCheckpoint ? 1 : 0,
      maxAttempts: 3,
      leaseOwner: seedFirstCheckpoint ? `expired-${runId}` : null,
      leaseExpiresAt: seedFirstCheckpoint
        ? new Date(Date.now() - 60_000)
        : null,
      heartbeatAt: seedFirstCheckpoint
        ? new Date(Date.now() - 60_000)
        : null,
      startedAt: seedFirstCheckpoint ? new Date(Date.now() - 120_000) : null,
    },
  });
  createdJobIds.push(job.id);

  await prisma.videoRenderSegment.createMany({
    data: segments.map((segment) => ({
      renderJobId: job.id,
      sequence: segment.sequence,
      startFrame: segment.startFrame,
      endFrame: segment.endFrame,
      durationFrames: segment.durationFrames,
      status:
        seedFirstCheckpoint && segment.sequence === 2
          ? "RENDERING"
          : "PENDING",
    })),
  });

  if (seedFirstCheckpoint) {
    const seedPath = path.join(fixtureRoot, `seed-${job.id}.mp4`);
    const allAssets = advertAsset
      ? [...sceneAssets, advertAsset]
      : sceneAssets;
    await renderSeedCheckpoint(config, allAssets, seedPath);
    const seedInfo = await stat(seedPath);
    const seedHash = await hashFile(seedPath);
    const storageKey =
      `org/${organizationId}/workspace/${workspaceId}` +
      `/video-renders/${job.id}/segments/segment-0001.mp4`;
    await uploadStoredFile({
      key: storageKey,
      filePath: seedPath,
      contentType: "video/mp4",
    });

    await prisma.videoRenderSegment.update({
      where: {
        renderJobId_sequence: {
          renderJobId: job.id,
          sequence: 1,
        },
      },
      data: {
        status: "COMPLETED",
        attemptCount: 1,
        outputStorageKey: storageKey,
        outputSizeBytes: BigInt(seedInfo.size),
        outputSha256: seedHash,
        checkpoint: {
          storageKey,
          sizeBytes: seedInfo.size,
          sha256: seedHash,
          startFrame: 0,
          endFrame: segments[0].endFrame,
        },
        completedAt: new Date(),
      },
    });
    await prisma.videoRenderJob.update({
      where: { id: job.id },
      data: { completedSegments: 1 },
    });
  }

  return { project, job, segments };
}

async function runWorkerOnce(projectId) {
  const child = spawn(process.execPath, [workerPath, "--once"], {
    cwd: SERVER_ROOT,
    windowsHide: true,
    env: {
      ...process.env,
      NODE_ENV: "test",
      VIDEO_RENDER_TEST_PROJECT_ID: projectId,
      VIDEO_RENDER_LEASE_SECONDS: "30",
      VIDEO_RENDER_POLL_MS: "250",
      VIDEO_RENDER_CONCURRENCY: "2",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdout = "";
  let pendingLine = "";
  let stderr = "";
  const events = [];
  let running = true;
  const closed = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => {
      running = false;
      resolve({ code, signal });
    });
  });

  child.stdout.on("data", (chunk) => {
    const text = chunk.toString();
    stdout = (stdout + text).slice(-500_000);
    const lines = (pendingLine + text).split(/\r?\n/);
    pendingLine = lines.pop() || "";
    for (const line of lines) {
      try {
        const event = JSON.parse(line);
        if (event.event) events.push(event);
      } catch {
        // Ignore non-JSON worker output.
      }
    }
  });
  child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk.toString()).slice(-20_000);
  });

  const observedHeartbeats = new Set();
  while (running) {
    await delay(1500);
    const jobs = await prisma.videoRenderJob.findMany({
      where: { projectId },
      select: { heartbeatAt: true },
    });
    for (const item of jobs) {
      if (item.heartbeatAt) observedHeartbeats.add(item.heartbeatAt.toISOString());
    }
  }

  const { code, signal } = await closed;
  if (code !== 0) {
    throw new Error(
      `Isolated worker exited with ${signal || code}.\n${stderr}\n${stdout}`
    );
  }

  return { events, stdout, stderr, observedHeartbeats: [...observedHeartbeats] };
}

function sampleRgb(videoPath, seconds) {
  const result = runFfmpeg([
    "-hide_banner", "-loglevel", "error", "-ss", String(seconds),
    "-i", videoPath, "-vf", "scale=1:1:flags=area", "-frames:v", "1",
    "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1",
  ], { encoding: "buffer" });
  assert.equal(result.stdout.length, 3, `No decodable frame at ${seconds}s.`);
  return [...result.stdout];
}

function assertDominantColor(rgb, color) {
  const [red, green, blue] = rgb;
  if (color === "blue") {
    assert.ok(blue > red * 1.7 && blue > green * 1.4, `Expected blue frame, got ${rgb}.`);
  } else if (color === "red") {
    assert.ok(red > green * 1.7 && red > blue * 1.7, `Expected red advert frame, got ${rgb}.`);
  } else if (color === "green") {
    assert.ok(green > red * 1.4 && green > blue * 1.4, `Expected green frame, got ${rgb}.`);
  }
}

async function inspectAdOutput(job, config) {
  const outputAsset = await prisma.mediaAsset.findUnique({
    where: { id: job.outputMediaAssetId },
  });
  assert.ok(outputAsset, "Worker did not register the final media asset.");
  const outputPath = path.join(storageRoot, ...outputAsset.storageKey.split("/"));
  const metadata = await getVideoMetadata(outputPath);
  const toleranceSeconds = Math.max(0.15, 2 / config.fps);
  assert.ok(
    Math.abs(metadata.durationInSeconds - config.finalDurationSeconds) <= toleranceSeconds,
    `Expected ${config.finalDurationSeconds}s; got ${metadata.durationInSeconds}s.`
  );
  assert.equal(metadata.width, 1280);
  assert.equal(metadata.height, 720);

  assertDominantColor(sampleRgb(outputPath, 30), "blue");
  assertDominantColor(sampleRgb(outputPath, 60.5), "red");
  assertDominantColor(sampleRgb(outputPath, 62), "green");
  assertDominantColor(sampleRgb(outputPath, 119), "green");

  const audio = runFfmpeg([
    "-hide_banner", "-i", outputPath, "-map", "0:a:0",
    "-af", "volumedetect", "-f", "null", "-",
  ]);
  const maxVolume = Number(
    audio.stderr.match(/max_volume:\s*(-?[\d.]+)\s*dB/)?.[1]
  );
  assert.ok(Number.isFinite(maxVolume) && maxVolume > -35,
    `Expected audible advertisement audio; got max volume ${maxVolume} dB.`);

  return {
    durationInSeconds: metadata.durationInSeconds,
    dimensions: `${metadata.width}x${metadata.height}`,
    frameSamples: {
      programmeBefore: sampleRgb(outputPath, 30),
      advertisement: sampleRgb(outputPath, 60.5),
      programmeAfter: sampleRgb(outputPath, 62),
      laterProgramme: sampleRgb(outputPath, 119),
    },
    advertAudioMaxVolumeDb: maxVolume,
    outputPath,
  };
}

async function inspectNoAdOutput(job, config) {
  const outputAsset = await prisma.mediaAsset.findUnique({
    where: { id: job.outputMediaAssetId },
  });
  assert.ok(outputAsset, "No-ad worker did not register the final media asset.");
  const outputPath = path.join(storageRoot, ...outputAsset.storageKey.split("/"));
  const metadata = await getVideoMetadata(outputPath);
  const toleranceSeconds = Math.max(0.15, 2 / config.fps);
  assert.ok(
    Math.abs(metadata.durationInSeconds - config.finalDurationSeconds) <= toleranceSeconds,
    `No-ad expected ${config.finalDurationSeconds}s; got ${metadata.durationInSeconds}s.`
  );
  assertDominantColor(sampleRgb(outputPath, 10), "blue");
  assertDominantColor(sampleRgb(outputPath, 40), "green");

  return { durationInSeconds: metadata.durationInSeconds, outputPath };
}

try {
  if (!ffmpegPath) throw new Error("ffmpeg-static has no executable path.");

  const database = await prisma.$queryRaw`
    SELECT current_database() AS name, host(inet_server_addr()) AS address
  `;
  if (
    database[0]?.name !== "diraflow_mediaai_concurrency_test" ||
    !["127.0.0.1", "::1"].includes(database[0]?.address)
  ) {
    throw new Error(
      `Safety stop: connected to ${database[0]?.name || "unknown"} ` +
      `at ${database[0]?.address || "unknown host"}; no fixtures created.`
    );
  }
  verifiedTestDatabase = true;

  const requiredColumns = await prisma.$queryRaw`
    SELECT table_name, column_name, data_type
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND (
        (table_name = 'MediaAsset' AND column_name = 'isAdvertisement')
        OR (
          table_name = 'VideoRenderJob'
          AND column_name IN ('commercialDurationSeconds', 'finalDurationSeconds')
        )
      )
  `;
  const requiredSchema = new Set(
    requiredColumns.map((column) => `${column.table_name}.${column.column_name}:${column.data_type}`)
  );
  assert.ok(
    requiredSchema.has("MediaAsset.isAdvertisement:boolean"),
    "Apply the advertisement-flag migration to the isolated test database first."
  );
  assert.ok(
    requiredSchema.has("VideoRenderJob.commercialDurationSeconds:double precision") &&
      requiredSchema.has("VideoRenderJob.finalDurationSeconds:double precision"),
    "Apply the fractional-render-duration migration to the isolated test database first."
  );

  const organization = await prisma.organization.create({
    data: {
      name: `Short Render Test ${runId}`,
      slug: `short-render-${runId}`,
    },
  });
  organizationId = organization.id;

  const user = await prisma.user.create({
    data: {
      email: `short-render-${runId}@example.invalid`,
      passwordHash: "test-only-not-a-real-password-hash",
      firstName: "Short",
      lastName: "Render Test",
    },
  });
  userId = user.id;

  const workspace = await prisma.workspace.create({
    data: {
      organizationId,
      name: `Short Render Workspace ${runId}`,
      slug: `short-render-${runId}`,
    },
  });
  workspaceId = workspace.id;

  const approvedContent = await prisma.content.create({
    data: {
      organizationId,
      workspaceId,
      createdById: userId,
      approvedById: userId,
      approvedAt: new Date(),
      title: `Synthetic approved source ${runId}`,
      type: "VIDEO",
      status: "APPROVED",
    },
  });

  const synthetic = await createSyntheticAssets();
  const blueAsset = await createStoredAsset({
    filePath: synthetic.bluePath,
    filename: "programme-blue.png",
    mimeType: "image/png",
    contentId: approvedContent.id,
  });
  const greenAsset = await createStoredAsset({
    filePath: synthetic.greenPath,
    filename: "programme-green.png",
    mimeType: "image/png",
    contentId: approvedContent.id,
  });
  const advertAsset = await createStoredAsset({
    filePath: synthetic.advertPath,
    filename: "approved-red-advert.mp4",
    mimeType: "video/mp4",
    contentId: approvedContent.id,
    isAdvertisement: true,
  });
  const advertMetadata = await getVideoMetadata(synthetic.advertPath);
  advertMetadata.sha256 = await hashFile(synthetic.advertPath);
  assert.ok(Math.abs(advertMetadata.durationInSeconds - 1.2) <= 1 / 30);

  const adConfig = makeProjectConfig({
    sceneAssets: [blueAsset, greenAsset],
    sceneDurationSeconds: 60,
    programmeDurationSeconds: 120,
    advertAsset,
    advertMetadata,
  });
  assert.equal(adConfig.timeline.filter((item) => item.type === "COMMERCIAL").length, 1);
  assert.equal(adConfig.commercialDurationSeconds, 1.2);
  assert.equal(adConfig.finalDurationSeconds, 121.2);
  assert.equal(adConfig.timeline[0].type, "SCENE");
  assert.equal(adConfig.timeline[1].type, "COMMERCIAL");
  assert.equal(adConfig.timeline[2].type, "SCENE");

  const adFixture = await createRenderFixture({
    title: "Programme-ad-programme retry",
    config: adConfig,
    programmeDurationSeconds: 120,
    seedFirstCheckpoint: true,
    sceneAssets: [blueAsset, greenAsset],
    advertAsset,
  });

  const adRun = await runWorkerOnce(adFixture.project.id);
  const completedAdJob = await prisma.videoRenderJob.findUnique({
    where: { id: adFixture.job.id },
    include: {
      project: true,
      segments: { orderBy: { sequence: "asc" } },
    },
  });
  assert.equal(completedAdJob.status, "COMPLETED");
  assert.equal(completedAdJob.attemptCount, 2, "Expired lease was not reclaimed.");
  assert.equal(completedAdJob.completedSegments, adFixture.segments.length);
  assert.equal(
    completedAdJob.project.config.commercials.length,
    1,
    "Retry changed or duplicated the pinned advertisement selection."
  );
  assert.equal(
    completedAdJob.project.config.commercials[0].visualAssetId,
    advertAsset.id,
    "Retry did not reuse the originally selected advertisement asset."
  );
  assert.ok(
    adRun.events.some((event) => event.event === "segment_checkpoint_reused"),
    "Worker did not reuse the completed segment checkpoint."
  );
  assert.ok(
    adRun.events.some((event) => event.event === "heartbeat_renewed"),
    "Worker did not emit a successful heartbeat during rendering."
  );
  assert.ok(
    adRun.observedHeartbeats.length >= 2,
    `Expected changing heartbeat timestamps; observed ${adRun.observedHeartbeats.length}.`
  );
  assert.ok(
    !adRun.events.some((event) =>
      ["worker_cycle_error", "heartbeat_error", "lease_lost", "worker_fatal"].includes(event.event)
    ),
    "Worker emitted a fatal, lease, heartbeat, or cycle error."
  );
  assert.equal(
    completedAdJob.segments.filter(
      (segment) => segment.status === "COMPLETED" && segment.outputStorageKey
    ).length,
    adFixture.segments.length
  );
  assert.equal(
    completedAdJob.segments[0].attemptCount,
    1,
    "The recovered worker re-rendered an already checkpointed segment."
  );
  let nextStartFrame = 0;
  for (const segment of completedAdJob.segments) {
    assert.equal(segment.startFrame, nextStartFrame, "Render segments are not contiguous.");
    assert.equal(
      segment.endFrame,
      segment.startFrame + segment.durationFrames - 1,
      `Segment ${segment.sequence} has inconsistent frame accounting.`
    );
    assert.ok(segment.checkpoint, `Segment ${segment.sequence} has no checkpoint.`);
    nextStartFrame = segment.endFrame + 1;
  }
  assert.equal(nextStartFrame, adConfig.finalDurationFrames);
  const adInspection = await inspectAdOutput(completedAdJob, adConfig);

  const noAdConfig = makeProjectConfig({
    sceneAssets: [blueAsset, greenAsset],
    sceneDurationSeconds: 30,
    programmeDurationSeconds: 60,
    advertAsset: null,
    advertMetadata: null,
  });
  assert.equal(noAdConfig.timeline.filter((item) => item.type === "COMMERCIAL").length, 0);
  assert.equal(noAdConfig.commercialDurationSeconds, 0);
  assert.equal(noAdConfig.finalDurationSeconds, 60);
  const noAdFixture = await createRenderFixture({
    title: "No-ad render",
    config: noAdConfig,
    programmeDurationSeconds: 60,
    sceneAssets: [blueAsset, greenAsset],
  });
  const noAdRun = await runWorkerOnce(noAdFixture.project.id);
  const completedNoAdJob = await prisma.videoRenderJob.findUnique({
    where: { id: noAdFixture.job.id },
    include: { segments: true },
  });
  assert.equal(completedNoAdJob.status, "COMPLETED");
  assert.equal(completedNoAdJob.commercialDurationSeconds, 0);
  const noAdInspection = await inspectNoAdOutput(completedNoAdJob, noAdConfig);

  console.log(JSON.stringify({
    test: "video_render_short_isolated_integration",
    database: database[0].name,
    worker: {
      adRetryAttemptCount: completedAdJob.attemptCount,
      recoveredCheckpointReused: true,
      heartbeatEvents: adRun.events.filter(
        (event) => event.event === "heartbeat_renewed"
      ).length,
      heartbeatTimestampsObserved: adRun.observedHeartbeats.length,
      workerErrors: [],
    },
    advertisementRender: {
      programmeDurationSeconds: adConfig.programmeDurationSeconds,
      sourceAdvertisementDurationSeconds: advertMetadata.durationInSeconds,
      frameAccountedAdvertisementDurationSeconds: adConfig.commercialDurationSeconds,
      expectedFinalDurationSeconds: adConfig.finalDurationSeconds,
      timelineOrder: adConfig.timeline.map((item) => item.type),
      commercialEntries: adConfig.timeline.filter((item) => item.type === "COMMERCIAL").length,
      segments: completedAdJob.segments.length,
      inspection: adInspection,
    },
    noAdvertisementRender: {
      programmeDurationSeconds: noAdConfig.programmeDurationSeconds,
      commercialDurationSeconds: noAdConfig.commercialDurationSeconds,
      expectedFinalDurationSeconds: noAdConfig.finalDurationSeconds,
      inspection: noAdInspection,
      workerCompleted: noAdRun.events.some((event) => event.event === "job_completed"),
    },
    passed: true,
  }, null, 2));
} finally {
  if (verifiedTestDatabase) {
    if (organizationId) {
      await prisma.organization.deleteMany({ where: { id: organizationId } });
    }
    if (workspaceId) {
      await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    }
    if (userId) {
      await prisma.user.deleteMany({ where: { id: userId } });
    }

    const remaining = createdJobIds.length
      ? await prisma.videoRenderJob.count({ where: { id: { in: createdJobIds } } })
      : 0;
    assert.equal(remaining, 0, "Isolated render job fixtures were not cleaned up.");
  }

  await prisma.$disconnect();
  await rm(storageRoot, { recursive: true, force: true });
  await rm(fixtureRoot, { recursive: true, force: true });
}
