import assert from "node:assert/strict";
import test from "node:test";

import {
  buildSegments,
  buildVideoTimeline,
  allocateNarratedSceneDurations,
  createVideoProject,
  getContentProductionStatus,
  inspectApprovedCommercialAssets,
  isRenderEligibleAdvertisement,
  listApprovedCommercialAssets,
  submitContentToProduction,
  validateProductionVideoConfig,
  validateVideoConfigForTests,
} from "./video.service.js";

function createPrismaDouble({
  wordCount = 4350,
  assets = [],
  attachments = [],
  contentStatus = "DRAFT",
} = {}) {
  const content = {
    id: "content-1",
    organizationId: "organization-1",
    workspaceId: "workspace-1",
    createdById: "user-1",
    title: "Production test",
    description: "A saved video script.",
    type: "SCRIPT",
    status: contentStatus,
    body: Array.from({ length: wordCount }, (_, index) => `word${index}`).join(" "),
  };
  const projects = [];
  const jobs = [];
  const auditLogs = [];
  const mediaAttachments = [...attachments];
  let nextProjectId = 1;
  let nextJobId = 1;
  let transactionTail = Promise.resolve();

  const tx = {
    async $queryRaw() {
      return [{ id: content.id }];
    },
    content: {
      async findFirst({ where }) {
        return where.id === content.id &&
          where.organizationId === content.organizationId &&
          where.workspaceId === content.workspaceId
          ? content
          : null;
      },
    },
    mediaAsset: {
      async findMany({ where = {}, skip = 0, take } = {}) {
        const matching = assets.filter((asset) =>
          (!where.id?.in || where.id.in.includes(asset.id)) &&
          (!where.contentId || asset.contentId === where.contentId) &&
          (!where.organizationId || asset.organizationId === where.organizationId) &&
          (!where.workspaceId || asset.workspaceId === where.workspaceId) &&
          (!where.status || asset.status === where.status) &&
          (where.isAdvertisement === undefined ||
            asset.isAdvertisement === where.isAdvertisement) &&
          (!where.mimeType?.startsWith ||
            asset.mimeType.startsWith(where.mimeType.startsWith)) &&
          (!where.content?.is ||
            (
              asset.content?.status === where.content.is.status &&
              asset.content?.organizationId === where.content.is.organizationId &&
              asset.content?.workspaceId === where.content.is.workspaceId
            )) &&
          (!where.OR || where.OR.some((condition) =>
            condition.originalFilename
              ? asset.originalFilename.toLowerCase().includes(
                  condition.originalFilename.contains.toLowerCase()
                )
              : asset.content?.title?.toLowerCase().includes(
                  condition.content.is.title.contains.toLowerCase()
                )
          ))
        );
        return matching.slice(skip, take === undefined ? undefined : skip + take);
      },
    },
    contentMediaAttachment: {
      async findMany({ where = {} } = {}) {
        return mediaAttachments
          .filter((attachment) =>
            attachment.contentId === where.contentId &&
            (!where.role || attachment.role === where.role)
          )
          .map((attachment) => ({
            ...attachment,
            mediaAsset:
              attachment.mediaAsset ||
              assets.find((asset) => asset.id === attachment.mediaAssetId) ||
              null,
          }));
      },
      async deleteMany({ where }) {
        const matching = mediaAttachments.filter((attachment) =>
          attachment.contentId === where.contentId &&
          (!where.role || attachment.role === where.role)
        );
        for (const attachment of matching) {
          mediaAttachments.splice(mediaAttachments.indexOf(attachment), 1);
        }
        return { count: matching.length };
      },
      async createMany({ data }) {
        mediaAttachments.push(...data);
        return { count: data.length };
      },
    },
    auditLog: {
      async findFirst({ where }) {
        return auditLogs.find((event) =>
          event.organizationId === where.organizationId &&
          event.workspaceId === where.workspaceId &&
          event.resourceId === where.resourceId &&
          event.action === where.action
        ) || null;
      },
      async create({ data }) {
        const event = { ...data, metadata: data.metadata, createdAt: new Date() };
        auditLogs.push(event);
        return event;
      },
    },
    videoProject: {
      async findFirst({ where }) {
        return projects.find((project) =>
          project.id === where.id &&
          project.organizationId === where.organizationId &&
          project.workspaceId === where.workspaceId
        ) || null;
      },
      async create({ data }) {
        const project = { id: `project-${nextProjectId++}`, ...data };
        projects.push(project);
        return project;
      },
      async update({ where, data }) {
        const project = projects.find((item) => item.id === where.id);
        Object.assign(project, data);
        return project;
      },
    },
    videoRenderJob: {
      async findFirst({ where }) {
        return jobs.find((job) =>
          job.id === where.id &&
          job.projectId === (where.projectId || job.projectId) &&
          (!where.status?.in || where.status.in.includes(job.status))
        ) || null;
      },
      async create({ data }) {
        const job = {
          id: `job-${nextJobId++}`,
          projectId: data.projectId,
          requestedById: data.requestedById,
          programmeDurationSeconds: data.programmeDurationSeconds,
          commercialDurationSeconds: data.commercialDurationSeconds,
          finalDurationSeconds: data.finalDurationSeconds,
          totalSegments: data.totalSegments,
          completedSegments: 0,
          status: "QUEUED",
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        jobs.push(job);
        return job;
      },
    },
  };

  return {
    ...tx,
    projects,
    jobs,
    auditLogs,
    mediaAttachments,
    async $transaction(callback) {
      const operation = transactionTail.then(() => callback(tx));
      transactionTail = operation.catch(() => {});
      return operation;
    },
  };
}

const request = {
  contentId: "content-1",
  organizationId: "organization-1",
  workspaceId: "workspace-1",
  userId: "user-1",
  settings: {
    programmeDurationSeconds: 60 * 30,
    fps: 30,
    resolution: "1080p",
    language: "english",
    speaker: 0,
    speechSpeed: 1,
    commercialAssetIds: [],
  },
};

function makeCommercialAsset(id, sourceDurationSeconds) {
  return {
    id,
    contentId: `content-${id}`,
    organizationId: "organization-1",
    workspaceId: "workspace-1",
    originalFilename: `${id}.mp4`,
    mimeType: "video/mp4",
    sizeBytes: 1200n,
    storageKey: `org/organization-1/workspace/workspace-1/${id}`,
    status: "AVAILABLE",
    isAdvertisement: true,
    sourceDurationSeconds,
    assetSha256: id.includes("1") ? "1".repeat(64) : "2".repeat(64),
    content: {
      id: `content-${id}`,
      title: `Approved advert ${id}`,
      status: "APPROVED",
      organizationId: "organization-1",
      workspaceId: "workspace-1",
    },
  };
}

function fakeCommercialAssetInspector(asset, fps) {
  const durationFrames = Math.ceil(asset.sourceDurationSeconds * fps);
  return {
    sourceDurationSeconds: asset.sourceDurationSeconds,
    durationFrames,
    durationSeconds: durationFrames / fps,
    assetSizeBytes: Number(asset.sizeBytes),
    assetSha256: asset.assetSha256,
  };
}

function validVideoConfig(programmeDurationSeconds, extras = {}) {
  const firstSceneDuration = Math.floor(programmeDurationSeconds / 2);
  const secondSceneDuration = programmeDurationSeconds - firstSceneDuration;
  return {
    programmeDurationSeconds,
    fps: 30,
    scenes: [
      { title: "Programme segment one", durationSeconds: firstSceneDuration },
      { title: "Programme segment two", durationSeconds: secondSceneDuration },
    ],
    commercials: [],
    ...extras,
  };
}
function verifiedCommercials(count, durations = []) {
  return Array.from({ length: count }, (_, index) => {
    const sourceDurationSeconds = durations[index] ?? 10;
    return {
      afterSceneIndex: 1,
      visualAssetId: `verified-ad-${index + 1}`,
      sourceDurationSeconds,
      durationFrames: Math.ceil(sourceDurationSeconds * 30),
      assetSizeBytes: 1024,
      assetSha256: String(index + 1).repeat(64),
    };
  });
}

test("Macus commercial count follows the programme duration bands", () => {
  const accepted = [
    [5 * 60, 1],
    [14 * 60 + 59, 1],
    [15 * 60, 2],
    [29 * 60 + 59, 2],
    [30 * 60, 3],
    [45 * 60, 3],
  ];

  for (const [programmeDurationSeconds, commercialCount] of accepted) {
    const config = validateProductionVideoConfig(
      validVideoConfig(programmeDurationSeconds, {
        commercials: verifiedCommercials(commercialCount),
      })
    );
    assert.equal(config.commercials.length, commercialCount);
    assert.equal(config.commercialPolicy, "MACUS");
  }

  const rejected = [
    [5 * 60, 2],
    [15 * 60, 3],
    [30 * 60, 4],
  ];

  for (const [programmeDurationSeconds, commercialCount] of rejected) {
    assert.throws(
      () => validateProductionVideoConfig(
        validVideoConfig(programmeDurationSeconds, {
          commercials: verifiedCommercials(commercialCount),
        })
      ),
      (error) =>
        error.statusCode === 400 &&
        /no more than/.test(error.message)
    );
  }
});

test("client-supplied Live News policy cannot bypass Macus commercial limits", () => {
  assert.throws(
    () => validateProductionVideoConfig(
      validVideoConfig(5 * 60, {
        commercialPolicy: "LIVE_NEWS",
        commercials: verifiedCommercials(2),
      })
    ),
    (error) =>
      error.statusCode === 400 &&
      /no more than 1 commercial/.test(error.message)
  );
});
test("Macus 30-to-45-minute programmes cap combined commercial runtime at 15 minutes", () => {
  const accepted = validateProductionVideoConfig(
    validVideoConfig(45 * 60, {
      commercials: verifiedCommercials(3, [300, 300, 300]),
    })
  );

  assert.equal(accepted.commercialDurationSeconds, 15 * 60);
  assert.equal(accepted.finalDurationSeconds, 60 * 60);

  assert.throws(
    () => validateProductionVideoConfig(
      validVideoConfig(30 * 60, {
        commercials: verifiedCommercials(3, [300, 300, 301]),
      })
    ),
    (error) =>
      error.statusCode === 400 &&
      /cannot exceed 15 minutes/.test(error.message)
  );
});

test("Macus final runtime cannot exceed 60 minutes", () => {
  const accepted = validateProductionVideoConfig(
    validVideoConfig(10 * 60, {
      commercials: verifiedCommercials(1, [50 * 60]),
    })
  );

  assert.equal(accepted.finalDurationSeconds, 60 * 60);

  assert.throws(
    () => validateProductionVideoConfig(
      validVideoConfig(10 * 60, {
        commercials: verifiedCommercials(1, [50 * 60 + 1]),
      })
    ),
    (error) =>
      error.statusCode === 400 &&
      /final runtime.*cannot exceed 60 minutes/i.test(error.message)
  );
});

test("Live News allows two commercials and rejects a third independently of programme duration", () => {
  const accepted = validateProductionVideoConfig(
    validVideoConfig(60, {
      commercials: verifiedCommercials(2),
    }),
    { commercialPolicy: "LIVE_NEWS" }
  );

  assert.equal(accepted.commercialPolicy, "LIVE_NEWS");
  assert.equal(accepted.commercials.length, 2);

  assert.throws(
    () => validateProductionVideoConfig(
      validVideoConfig(60, {
        commercials: verifiedCommercials(3),
      }),
      { commercialPolicy: "LIVE_NEWS" }
    ),
    (error) =>
      error.statusCode === 400 &&
      /Live News can include no more than 2/.test(error.message)
  );
});

test("production validation accepts 1-, intermediate- and 45-minute durations", () => {
  assert.equal(
    validateProductionVideoConfig(validVideoConfig(60))
      .programmeDurationSeconds,
    60
  );
  assert.equal(
    validateProductionVideoConfig(validVideoConfig(17 * 60))
      .programmeDurationSeconds,
    17 * 60
  );
  assert.equal(
    validateProductionVideoConfig(validVideoConfig(30 * 60))
      .programmeDurationSeconds,
    30 * 60
  );
  assert.equal(
    validateProductionVideoConfig(validVideoConfig(45 * 60))
      .programmeDurationSeconds,
    45 * 60
  );
});

test("recorded narration duration is validated in seconds across supported frame rates", () => {
  const config = validateProductionVideoConfig(validVideoConfig(30 * 60, {
    fps: 24,
    recordedVoiceAssetId: "voice-1",
    recordedVoiceDurationFrames: 30 * 60 * 30,
    recordedVoiceDurationSeconds: 30 * 60,
    recordedVoiceAssetSizeBytes: 2400,
    recordedVoiceAssetSha256: "a".repeat(64),
  }));
  assert.equal(config.recordedVoiceDurationSeconds, 30 * 60);
  assert.throws(
    () => validateProductionVideoConfig(validVideoConfig(30 * 60, {
      fps: 24,
      recordedVoiceAssetId: "voice-1",
      recordedVoiceDurationFrames: 30 * 60 * 30,
      recordedVoiceDurationSeconds: 30 * 60 - 1,
      recordedVoiceAssetSizeBytes: 2400,
      recordedVoiceAssetSha256: "a".repeat(64),
    })),
    (error) => error.statusCode === 400 && /Recorded voice duration/.test(error.message)
  );
});

test("measured narration durations are used without padding or time stretching", () => {
  const sceneDurations = allocateNarratedSceneDurations(
    [19.999, 20.001, 20],
    30,
    60
  );
  assert.equal(sceneDurations.reduce((total, duration) => total + duration, 0), 60);
  assert.deepEqual(sceneDurations, [20, 20, 20]);
  assert.throws(
    () => allocateNarratedSceneDurations([58], 30, 60),
    (error) =>
      error.statusCode === 400 &&
      /No padding or time stretching was applied/.test(error.message)
  );
});

test("production validation rejects programme durations outside 1-45 minutes", () => {
  for (const programmeDurationSeconds of [59, 45 * 60 + 1]) {
    assert.throws(
      () => validateProductionVideoConfig(
        validVideoConfig(programmeDurationSeconds)
      ),
      (error) =>
        error.statusCode === 400 &&
        /between 1 and 45 minutes/.test(error.message)
    );
  }
});

test("one-minute production duration and internal short fixtures validate", () => {
  const shortConfig = {
    programmeDurationSeconds: 60,
    fps: 30,
    scenes: [{ title: "Short internal fixture", durationSeconds: 60 }],
    commercials: [],
  };

  assert.equal(validateVideoConfigForTests(shortConfig).finalDurationSeconds, 60);
  assert.equal(buildSegments(60, 30).length, 1);
  assert.equal(validateProductionVideoConfig(shortConfig).finalDurationSeconds, 60);
});

test("direct production project creation accepts a one-minute programme", async () => {
  const prismaClient = createPrismaDouble({ wordCount: 10 });
  const project = await createVideoProject({
    organizationId: "organization-1",
    workspaceId: "workspace-1",
    userId: "user-1",
    title: "Short production project",
    config: validVideoConfig(60),
    prismaClient,
  });

  assert.equal(project.config.programmeDurationSeconds, 60);
});

test("production submissions reject duration-only commercial settings", () => {
  assert.throws(
    () => validateProductionVideoConfig(validVideoConfig(30 * 60, {
      commercialSettings: { count: 1, durationSeconds: 10 },
    })),
    (error) => error.statusCode === 400 && /approved advertisement video assets/.test(error.message)
  );
});

test("selected adverts use inspected durations and are placed between programme scenes", async () => {
  const assets = [
    makeCommercialAsset("ad-1", 15.25),
    makeCommercialAsset("ad-2", 25),
  ];
  const prismaClient = createPrismaDouble({ assets });
  const project = await createVideoProject({
    organizationId: "organization-1",
    workspaceId: "workspace-1",
    userId: "user-1",
    title: "Programme with approved adverts",
    config: validVideoConfig(30 * 60, {
    scenes: [
      { title: "Opening", durationSeconds: 450 },
      { title: "Segment two", durationSeconds: 450 },
      { title: "Segment three", durationSeconds: 450 },
      { title: "Closing", durationSeconds: 450 },
    ],
      commercialAssetIds: ["ad-1", "ad-2"],
    }),
    prismaClient,
    assetInspector: fakeCommercialAssetInspector,
  });
  const config = project.config;
  const timeline = buildVideoTimeline(config);

  assert.equal(config.programmeDurationSeconds, 30 * 60);
  assert.equal(config.commercialDurationSeconds, 40.266666666666666);
  assert.equal(config.finalDurationSeconds, 30 * 60 + config.commercialDurationSeconds);
  assert.deepEqual(
    config.commercials.map((commercial) => commercial.afterSceneIndex),
    [1, 2],
  );
  assert.deepEqual(
    config.commercials.map((commercial) => commercial.visualAssetId),
    ["ad-1", "ad-2"],
  );
  assert.deepEqual(
    config.commercials.map((commercial) => commercial.sourceDurationSeconds),
    [15.25, 25],
  );
  assert.deepEqual(
    timeline.timeline.map((item) => item.type),
    ["SCENE", "COMMERCIAL", "SCENE", "COMMERCIAL", "SCENE", "SCENE"],
  );
  assert.equal(timeline.timeline[1].commercial.visualAssetId, "ad-1");
  assert.equal(timeline.timeline[3].commercial.visualAssetId, "ad-2");
  assert.equal(
    timeline.timeline[1].startFrame,
    timeline.timeline[0].endFrame + 1,
  );
  assert.equal(timeline.timeline[0].narrationStartFrame, 0);
  assert.equal(
    timeline.timeline[2].narrationStartFrame,
    timeline.timeline[0].durationFrames,
  );
  assert.equal(timeline.finalDurationSeconds, config.finalDurationSeconds);
});

test("no selected advertisements leave programme-only runtime and timeline", async () => {
  const project = await createVideoProject({
    organizationId: "organization-1",
    workspaceId: "workspace-1",
    userId: "user-1",
    title: "Programme without adverts",
    config: validVideoConfig(30 * 60),
    prismaClient: createPrismaDouble(),
  });
  const timeline = buildVideoTimeline(project.config);

  assert.deepEqual(project.config.commercials, []);
  assert.equal(project.config.commercialDurationSeconds, 0);
  assert.equal(project.config.finalDurationSeconds, 30 * 60);
  assert.equal(
    timeline.timeline.every((item) => item.type === "SCENE"),
    true,
  );
  assert.equal(timeline.finalDurationSeconds, 30 * 60);
});

test("segments continuously account for programme plus commercial frames", () => {
  const programmeSeconds = 30 * 60;
  const fps = 30;
  const finalDurationSeconds = programmeSeconds + 40.266666666666666;
  const segments = buildSegments(finalDurationSeconds, fps);
  const totalFrames = segments.reduce(
    (total, segment) => total + segment.durationFrames,
    0
  );

  assert.equal(totalFrames, Math.round(finalDurationSeconds * fps));
  assert.equal(segments[0].startFrame, 0);
  for (let index = 1; index < segments.length; index += 1) {
    assert.equal(
      segments[index].startFrame,
      segments[index - 1].endFrame + 1
    );
  }
  assert.equal(segments.at(-1).endFrame, totalFrames - 1);
});

test("missing or unapproved advertisement assets are rejected before project creation", async () => {
  const prismaClient = createPrismaDouble();

  await assert.rejects(
    createVideoProject({
      organizationId: "organization-1",
      workspaceId: "workspace-1",
      userId: "user-1",
      title: "Missing advert",
      config: validVideoConfig(30 * 60, {
        commercialAssetIds: ["missing-ad"],
      }),
      prismaClient,
      assetInspector: fakeCommercialAssetInspector,
    }),
    (error) =>
      error.statusCode === 400 &&
      /available video asset linked to approved content/.test(error.message),
  );

  assert.equal(prismaClient.projects.length, 0);
});

test("ordinary approved video assets are excluded from advertisement selection", async () => {
  const ordinaryVideo = makeCommercialAsset("ordinary-video", 15);
  ordinaryVideo.isAdvertisement = false;
  const prismaClient = createPrismaDouble({ assets: [ordinaryVideo] });

  await assert.rejects(
    createVideoProject({
      organizationId: "organization-1",
      workspaceId: "workspace-1",
      userId: "user-1",
      title: "Ordinary video is not an advert",
      config: validVideoConfig(30 * 60, {
        commercialAssetIds: ["ordinary-video"],
      }),
      prismaClient,
      assetInspector: fakeCommercialAssetInspector,
    }),
    (error) =>
      error.statusCode === 400 &&
      /explicitly marked as an advertisement/.test(error.message),
  );

  assert.equal(prismaClient.projects.length, 0);
});

test("advertisement selector lists only explicitly classified videos", async () => {
  const advertisement = makeCommercialAsset("advertisement-1", 15);
  const ordinaryVideo = makeCommercialAsset("ordinary-video", 18);
  ordinaryVideo.isAdvertisement = false;
  const assets = await listApprovedCommercialAssets({
    organizationId: "organization-1",
    workspaceId: "workspace-1",
    prismaClient: createPrismaDouble({ assets: [advertisement, ordinaryVideo] }),
  });

  assert.deepEqual(assets.map((asset) => asset.id), ["advertisement-1"]);
  assert.equal(assets[0].isAdvertisement, true);
});

test("advertisement selector searches filenames and titles with pagination", async () => {
  const first = makeCommercialAsset("first-ad", 15);
  first.originalFilename = "launch-spot.mp4";
  first.content.title = "Spring campaign";
  const second = makeCommercialAsset("second-ad", 18);
  second.originalFilename = "other.mp4";
  second.content.title = "Spring campaign";
  const results = await listApprovedCommercialAssets({
    organizationId: "organization-1",
    workspaceId: "workspace-1",
    search: "spring",
    limit: 1,
    offset: 1,
    prismaClient: createPrismaDouble({ assets: [first, second] }),
  });

  assert.deepEqual(results.map((asset) => asset.id), ["second-ad"]);
});

test("invalid advertisement duration or integrity metadata is rejected", async () => {
  const prismaClient = createPrismaDouble({
    assets: [makeCommercialAsset("ad-1", 15)],
  });

  await assert.rejects(
    createVideoProject({
      organizationId: "organization-1",
      workspaceId: "workspace-1",
      userId: "user-1",
      title: "Invalid advert",
      config: validVideoConfig(30 * 60, {
        commercialAssetIds: ["ad-1"],
      }),
      prismaClient,
      assetInspector: async () => ({
        sourceDurationSeconds: Number.NaN,
        durationFrames: 0,
        durationSeconds: 0,
        assetSizeBytes: 1200,
        assetSha256: "invalid",
      }),
    }),
    (error) =>
      error.statusCode === 400 &&
      /valid video duration or file-integrity metadata/.test(error.message),
  );

  assert.equal(prismaClient.projects.length, 0);
});

test("render validation rejects an advertisement unmarked before a retry", () => {
  const project = {
    organizationId: "organization-1",
    workspaceId: "workspace-1",
  };
  const asset = makeCommercialAsset("ad-1", 15);

  assert.equal(isRenderEligibleAdvertisement(asset, project), true);
  asset.isAdvertisement = false;
  assert.equal(isRenderEligibleAdvertisement(asset, project), false);
});

test("duplicate advertisement selections are rejected", async () => {
  await assert.rejects(
    inspectApprovedCommercialAssets({
      assetIds: ["ad-1", "ad-1"],
      organizationId: "organization-1",
      workspaceId: "workspace-1",
      assetInspector: fakeCommercialAssetInspector,
      prismaClient: createPrismaDouble({
        assets: [makeCommercialAsset("ad-1", 15)],
      }),
    }),
    (error) =>
      error.statusCode === 400 &&
      /cannot be selected more than once/.test(error.message),
  );
});

test("production approval rejects DRAFT content without creating a handoff", async () => {
  const prismaClient = createPrismaDouble({ contentStatus: "DRAFT" });

  await assert.rejects(
    submitContentToProduction({
      ...request,
      prismaClient,
      requireApprovedContent: true,
    }),
    (error) =>
      error.statusCode === 400 &&
      /Only approved content can be authorised for production/.test(error.message)
  );

  assert.equal(prismaClient.projects.length, 0);
  assert.equal(prismaClient.jobs.length, 0);
  assert.equal(prismaClient.auditLogs.length, 0);
});

test("production approval hands off APPROVED content and records approval metadata", async () => {
  const prismaClient = createPrismaDouble({ contentStatus: "APPROVED" });

  const result = await submitContentToProduction({
    ...request,
    prismaClient,
    requireApprovedContent: true,
  });

  assert.equal(result.reused, false);
  assert.equal(prismaClient.projects.length, 1);
  assert.equal(prismaClient.jobs.length, 1);
  assert.equal(prismaClient.auditLogs.length, 1);

  const audit = prismaClient.auditLogs[0];
  assert.equal(audit.action, "CONTENT_PRODUCTION_SUBMITTED");
  assert.equal(audit.userId, request.userId);
  assert.equal(audit.metadata.approvalType, "PRODUCTION_APPROVAL");
  assert.equal(audit.metadata.approvedContentStatus, "APPROVED");
  assert.equal(audit.metadata.handoffStatus, "SUBMITTED_TO_PRODUCTION");
});
test("production handoff atomically records one project, render job and audit event", async () => {
  const prismaClient = createPrismaDouble();

  const result = await submitContentToProduction({
    ...request,
    prismaClient,
  });

  assert.equal(result.reused, false);
  assert.equal(result.project.status, "RENDERING");
  assert.equal(result.job.status, "QUEUED");
  assert.equal(prismaClient.projects.length, 1);
  assert.equal(prismaClient.jobs.length, 1);
  assert.equal(prismaClient.jobs[0].programmeDurationSeconds, 30 * 60);
  assert.equal(prismaClient.jobs[0].commercialDurationSeconds, 0);
  assert.equal(prismaClient.jobs[0].finalDurationSeconds, 30 * 60);
  assert.equal(prismaClient.projects[0].config.finalDurationSeconds, 30 * 60);
  assert.equal(
    prismaClient.projects[0].config.scenes.reduce(
      (total, scene) => total + scene.durationSeconds,
      0
    ),
    30 * 60
  );
  assert.equal(prismaClient.auditLogs.length, 1);
  assert.equal(
    prismaClient.auditLogs[0].action,
    "CONTENT_PRODUCTION_SUBMITTED"
  );

  const production = await getContentProductionStatus({
    contentId: request.contentId,
    organizationId: request.organizationId,
    workspaceId: request.workspaceId,
    prismaClient,
  });
  assert.equal(production.project.id, result.project.id);
  assert.equal(production.job.id, result.job.id);
  assert.equal(production.job.programmeDurationSeconds, 30 * 60);
  assert.equal(production.job.commercialDurationSeconds, 0);
  assert.equal(production.job.finalDurationSeconds, 30 * 60);
  assert.equal(production.progress, 0);
});

test("production handoff accepts 45 programme minutes and adds actual advert durations", async () => {
  const assets = [
    makeCommercialAsset("ad-1", 15.25),
    makeCommercialAsset("ad-2", 30),
  ];
  const prismaClient = createPrismaDouble({ wordCount: 6525, assets });
  const expectedCommercialSeconds = (458 + 900) / 30;
  const result = await submitContentToProduction({
    ...request,
    settings: {
      ...request.settings,
      programmeDurationSeconds: 45 * 60,
      commercialAssetIds: ["ad-1", "ad-2"],
      commercialDurationSeconds: expectedCommercialSeconds,
    },
    prismaClient,
    assetInspector: fakeCommercialAssetInspector,
  });

  assert.equal(result.project.config.programmeDurationSeconds, 45 * 60);
  assert.equal(result.project.config.commercialDurationSeconds, expectedCommercialSeconds);
  assert.equal(
    result.project.config.finalDurationSeconds,
    45 * 60 + expectedCommercialSeconds,
  );
  assert.equal(result.job.programmeDurationSeconds, 45 * 60);
  assert.equal(result.job.commercialDurationSeconds, expectedCommercialSeconds);
  assert.equal(result.job.finalDurationSeconds, 45 * 60 + expectedCommercialSeconds);
  assert.deepEqual(
    result.project.config.commercials.map((commercial) => commercial.visualAssetId),
    ["ad-1", "ad-2"],
  );
});

test("first production handoff rejects a commercial duration mismatch without creating records", async () => {
  const assets = [makeCommercialAsset("ad-1", 15.25)];
  const prismaClient = createPrismaDouble({ assets });

  await assert.rejects(
    submitContentToProduction({
      ...request,
      settings: {
        ...request.settings,
        commercialAssetIds: ["ad-1"],
        commercialDurationSeconds: 16,
      },
      prismaClient,
      assetInspector: fakeCommercialAssetInspector,
    }),
    /Inspected commercial runtime does not match the verified Live News placement duration/,
  );

  assert.equal(prismaClient.projects.length, 0);
  assert.equal(prismaClient.jobs.length, 0);
  assert.equal(prismaClient.auditLogs.length, 0);
});
test("production pins recorded narration and never generates Murivo narration for that source", async () => {
  const voice = {
    id: "voice-1",
    organizationId: "organization-1",
    workspaceId: "workspace-1",
    contentId: null,
    originalFilename: "programme-narration.mp3",
    mimeType: "audio/mpeg",
    sizeBytes: 2400n,
    storageKey: "org/organization-1/workspace/workspace-1/voice-1",
    status: "AVAILABLE",
    isAdvertisement: false,
  };
  const attachment = {
    contentId: "content-1",
    mediaAssetId: voice.id,
    role: "RECORDED_VOICE",
    slot: "primary",
    durationFrames: 30 * 60 * 30,
    durationSeconds: 30 * 60,
    assetSizeBytes: 2400n,
    assetSha256: "a".repeat(64),
    mediaAsset: voice,
  };
  const prismaClient = createPrismaDouble({
    assets: [voice],
    attachments: [attachment],
  });
  const result = await submitContentToProduction({
    ...request,
    prismaClient,
    recordedVoiceInspector: async () => ({
      durationFrames: 30 * 60 * 30,
      durationSeconds: 30 * 60,
      assetSizeBytes: 2400,
      assetSha256: "a".repeat(64),
    }),
  });

  assert.equal(result.project.config.narrationSource, "RECORDED_VOICE");
  assert.equal(result.project.config.recordedVoiceAssetId, voice.id);
  assert.equal(result.project.config.recordedVoiceDurationSeconds, 30 * 60);
  assert.equal(result.project.config.recordedVoiceAssetSizeBytes, 2400);
  assert.equal(result.project.config.recordedVoiceAssetSha256, "a".repeat(64));
  assert.equal(result.project.config.musicAssetId, null);
});

test("one-minute recorded narration uses the duration measured from its audio asset", async () => {
  const voice = {
    id: "voice-short",
    organizationId: "organization-1",
    workspaceId: "workspace-1",
    contentId: null,
    originalFilename: "one-minute-narration.mp3",
    mimeType: "audio/mpeg",
    sizeBytes: 2400n,
    storageKey: "voice-short",
    status: "AVAILABLE",
    isAdvertisement: false,
  };
  const prismaClient = createPrismaDouble({
    wordCount: 8,
    assets: [voice],
    attachments: [{
      contentId: "content-1",
      mediaAssetId: voice.id,
      role: "RECORDED_VOICE",
      slot: "primary",
      durationFrames: 60 * 30,
      durationSeconds: 60,
      assetSizeBytes: 2400n,
      assetSha256: "b".repeat(64),
      mediaAsset: voice,
    }],
  });
  const result = await submitContentToProduction({
    ...request,
    settings: { ...request.settings, programmeDurationSeconds: 60 },
    prismaClient,
    recordedVoiceInspector: async () => ({
      durationFrames: 60 * 30,
      durationSeconds: 60,
      assetSizeBytes: 2400,
      assetSha256: "b".repeat(64),
    }),
  });

  assert.equal(result.project.config.narrationSource, "RECORDED_VOICE");
  assert.equal(result.project.config.recordedVoiceDurationSeconds, 60);
  assert.equal(result.job.programmeDurationSeconds, 60);
  assert.equal(result.job.finalDurationSeconds, 60);
});

test("production rejects recorded voice whose duration differs from programme content", async () => {
  const voice = {
    id: "voice-1",
    organizationId: "organization-1",
    workspaceId: "workspace-1",
    contentId: null,
    originalFilename: "short-narration.mp3",
    mimeType: "audio/mpeg",
    sizeBytes: 2400n,
    storageKey: "voice-1",
    status: "AVAILABLE",
    isAdvertisement: false,
  };
  const prismaClient = createPrismaDouble({
    assets: [voice],
    attachments: [{
      contentId: "content-1",
      mediaAssetId: voice.id,
      role: "RECORDED_VOICE",
      slot: "primary",
      durationFrames: 30 * 60 * 30,
      durationSeconds: 30 * 60,
      assetSizeBytes: 2400n,
      assetSha256: "a".repeat(64),
      mediaAsset: voice,
    }],
  });

  await assert.rejects(
    submitContentToProduction({
      ...request,
      prismaClient,
      recordedVoiceInspector: async () => ({
        durationFrames: 30 * 60 * 30 - 2,
        durationSeconds: 30 * 60 - 2 / 30,
        assetSizeBytes: 2400,
        assetSha256: "a".repeat(64),
      }),
    }),
    (error) => error.statusCode === 400 && /changed after it was attached/.test(error.message)
  );

  assert.equal(prismaClient.projects.length, 0);
  assert.equal(prismaClient.jobs.length, 0);
});

test("repeated production handoff reuses the recorded project and job", async () => {
  const prismaClient = createPrismaDouble();
  const first = await submitContentToProduction({
    ...request,
    prismaClient,
  });
  const second = await submitContentToProduction({
    ...request,
    prismaClient,
  });

  assert.equal(second.reused, true);
  assert.equal(second.project.id, first.project.id);
  assert.equal(second.job.id, first.job.id);
  assert.equal(prismaClient.projects.length, 1);
  assert.equal(prismaClient.jobs.length, 1);
  assert.equal(prismaClient.auditLogs.length, 1);
});

test("incomplete prior production handoff fails safely without creating duplicates", async () => {
  for (const missingRecord of ["project", "job"]) {
    const prismaClient = createPrismaDouble();
    await submitContentToProduction({ ...request, prismaClient });

    if (missingRecord === "project") {
      prismaClient.projects.splice(0, 1);
    } else {
      prismaClient.jobs.splice(0, 1);
    }

    await assert.rejects(
      submitContentToProduction({ ...request, prismaClient }),
      (error) =>
        error.statusCode === 409 &&
        /existing production handoff is incomplete/.test(error.message)
    );

    assert.equal(prismaClient.projects.length, missingRecord === "project" ? 0 : 1);
    assert.equal(prismaClient.jobs.length, missingRecord === "job" ? 0 : 1);
    assert.equal(prismaClient.auditLogs.length, 1);
  }
});
test("repeated advertisement handoff does not duplicate its saved attachment", async () => {
  const advertisement = makeCommercialAsset("ad-1", 15);
  const prismaClient = createPrismaDouble({ assets: [advertisement] });
  const settings = {
    ...request.settings,
    commercialAssetIds: ["ad-1"],
  };
  await submitContentToProduction({
    ...request,
    settings,
    prismaClient,
    assetInspector: fakeCommercialAssetInspector,
  });
  await submitContentToProduction({
    ...request,
    settings,
    prismaClient,
    assetInspector: fakeCommercialAssetInspector,
  });

  assert.equal(prismaClient.jobs.length, 1);
  assert.equal(prismaClient.projects.length, 1);
  assert.equal(prismaClient.mediaAttachments.length, 1);
  assert.equal(prismaClient.mediaAttachments[0].role, "ADVERTISEMENT");
  assert.equal(prismaClient.mediaAttachments[0].mediaAssetId, "ad-1");
});

test("repeated handoff rejects a production duration below one minute", async () => {
  const prismaClient = createPrismaDouble();
  await submitContentToProduction({ ...request, prismaClient });

  await assert.rejects(
    submitContentToProduction({
      ...request,
      settings: {
        ...request.settings,
        programmeDurationSeconds: 59,
      },
      prismaClient,
    }),
    (error) =>
      error.statusCode === 400 &&
      /between 1 and 45 minutes/.test(error.message)
  );

  assert.equal(prismaClient.projects.length, 1);
  assert.equal(prismaClient.jobs.length, 1);
});

test("production status reports the actual render failure without changing the draft", async () => {
  const prismaClient = createPrismaDouble();
  await submitContentToProduction({ ...request, prismaClient });
  Object.assign(prismaClient.jobs[0], {
    status: "FAILED",
    errorCode: "NARRATION_FAILED",
    errorMessage: "Narration provider failed.",
  });

  const production = await getContentProductionStatus({
    contentId: request.contentId,
    organizationId: request.organizationId,
    workspaceId: request.workspaceId,
    prismaClient,
  });

  assert.equal(production.job.status, "FAILED");
  assert.equal(production.job.errorCode, "NARRATION_FAILED");
  assert.equal(production.job.errorMessage, "Narration provider failed.");
  assert.equal(prismaClient.auditLogs.length, 1);
});

test("short non-empty scripts can be submitted for a one-minute programme", async () => {
  const prismaClient = createPrismaDouble({ wordCount: 10 });
  const result = await submitContentToProduction({
    ...request,
    settings: {
      ...request.settings,
      programmeDurationSeconds: 60,
      speechSpeed: 0.1,
    },
    prismaClient,
  });

  assert.equal(result.project.config.programmeDurationSeconds, 60);
  assert.equal(result.project.config.scenes.length, 1);
  assert.equal(result.job.programmeDurationSeconds, 60);
  assert.equal(result.job.finalDurationSeconds, 60);
});

test("production handoff rejects invalid duration before creating records", async () => {
  for (const programmeDurationSeconds of [59, 45 * 60 + 1]) {
    const prismaClient = createPrismaDouble();

    await assert.rejects(
      submitContentToProduction({
        ...request,
        settings: {
          ...request.settings,
          programmeDurationSeconds,
        },
        prismaClient,
      }),
      (error) =>
        error.statusCode === 400 &&
        /between 1 and 45 minutes/.test(error.message)
    );

    assert.equal(prismaClient.projects.length, 0);
    assert.equal(prismaClient.jobs.length, 0);
    assert.equal(prismaClient.auditLogs.length, 0);
  }
});

test("production handoff rejects another workspace before reading attachments", async () => {
  const prismaClient = createPrismaDouble();
  const originalFindMany = prismaClient.contentMediaAttachment.findMany.bind(
    prismaClient.contentMediaAttachment
  );
  let attachmentReads = 0;

  prismaClient.contentMediaAttachment.findMany = async (...args) => {
    attachmentReads += 1;
    return originalFindMany(...args);
  };

  await assert.rejects(
    submitContentToProduction({
      ...request,
      workspaceId: "another-workspace",
      prismaClient,
    }),
    (error) => error.statusCode === 404
  );

  assert.equal(attachmentReads, 0);
  assert.equal(prismaClient.projects.length, 0);
  assert.equal(prismaClient.jobs.length, 0);
  assert.equal(prismaClient.auditLogs.length, 0);
});
