import assert from "node:assert/strict";
import test from "node:test";

import {
  claimNextVideoRenderJob,
  recordVideoRenderJobFailure,
} from "./video-render-lease.service.js";
import { isRenderEligibleAdvertisement } from "./video.service.js";

test("expired lease recovery preserves completed ad checkpoints and selected assets", async () => {
  const commercials = [
    {
      commercialIndex: 1,
      visualAssetId: "approved-ad-1",
      assetSha256: "a".repeat(64),
      durationFrames: 451,
      durationSeconds: 451 / 30,
      afterSceneIndex: 2,
    },
  ];
  const project = {
    id: "project-1",
    organizationId: "organization-1",
    workspaceId: "workspace-1",
    config: { commercials },
  };
  const completedCheckpoint = {
    storageKey: "segment-2.mp4",
    sha256: "b".repeat(64),
    startFrame: 1800,
    endFrame: 3599,
  };
  const segments = [
    { id: "segment-1", status: "RENDERING", checkpoint: null },
    {
      id: "segment-2",
      status: "COMPLETED",
      checkpoint: completedCheckpoint,
    },
  ];
  const job = {
    id: "job-1",
    projectId: project.id,
    status: "RENDERING",
    attemptCount: 1,
    maxAttempts: 3,
    startedAt: new Date(),
    project,
    segments,
  };
  let findManyCall = 0;

  const tx = {
    videoRenderJob: {
      async findMany() {
        findManyCall += 1;
        return [{
          id: job.id,
          projectId: job.projectId,
          status: job.status,
          attemptCount: job.attemptCount,
          maxAttempts: job.maxAttempts,
          startedAt: job.startedAt,
        }];
      },
      async updateMany({ data }) {
        if (data.status === "CLAIMED") {
          Object.assign(job, data);
          return { count: 1 };
        }
        return { count: 0 };
      },
      async findUnique() {
        return job;
      },
    },
    videoRenderSegment: {
      async updateMany({ where, data }) {
        for (const segment of segments) {
          if (segment.status === where.status) Object.assign(segment, data);
        }
        return { count: 1 };
      },
    },
  };
  const prismaClient = {
    async $transaction(callback) {
      return callback(tx);
    },
  };

  const claimed = await claimNextVideoRenderJob({
    workerId: "retry-worker",
    leaseSeconds: 120,
    prismaClient,
  });

  assert.equal(findManyCall, 2);
  assert.equal(claimed.status, "CLAIMED");
  assert.equal(job.attemptCount, 2, "recovering an unrecorded expired lease consumes one failure attempt");
  assert.deepEqual(claimed.project.config.commercials, commercials);
  assert.equal(claimed.project.config.commercials.length, 1);
  assert.equal(segments[0].status, "PENDING");
  assert.equal(segments[1].status, "COMPLETED");
  assert.deepEqual(segments[1].checkpoint, completedCheckpoint);

  const recoveredAsset = {
    organizationId: project.organizationId,
    workspaceId: project.workspaceId,
    status: "AVAILABLE",
    isAdvertisement: true,
    mimeType: "video/mp4",
    content: {
      status: "APPROVED",
      organizationId: project.organizationId,
      workspaceId: project.workspaceId,
    },
  };
  assert.equal(isRenderEligibleAdvertisement(recoveredAsset, project), true);
  recoveredAsset.isAdvertisement = false;
  assert.equal(isRenderEligibleAdvertisement(recoveredAsset, project), false);
});


test("exhausted render retries marks its linked Live News edition failed", async () => {
  const job = {
    id: "job-exhausted",
    projectId: "project-exhausted",
    status: "RENDERING",
    attemptCount: 3,
    maxAttempts: 3,
  };
  let findManyCall = 0;
  let renderJobFailure = null;
  let projectFailure = null;
  let editionFailure = null;

  const tx = {
    videoRenderJob: {
      async findMany() {
        findManyCall += 1;
        return findManyCall === 1 ? [job] : [];
      },
      async updateMany(args) {
        if (args.data.status === "FAILED") {
          renderJobFailure = args;
          return { count: 1 };
        }
        return { count: 0 };
      },
    },
    videoProject: {
      async updateMany(args) {
        projectFailure = args;
        return { count: 1 };
      },
    },
    newsEdition: {
      async updateMany(args) {
        editionFailure = args;
        return { count: 1 };
      },
    },
  };

  const prismaClient = {
    async $transaction(callback) {
      return callback(tx);
    },
  };

  const claimed = await claimNextVideoRenderJob({
    workerId: "retry-worker",
    leaseSeconds: 120,
    prismaClient,
  });

  assert.equal(claimed, null);
  assert.equal(findManyCall, 2);
  assert.equal(renderJobFailure.data.errorCode, "RETRY_LIMIT_EXCEEDED");
  assert.equal(projectFailure.where.id, job.projectId);
  assert.deepEqual(editionFailure.where, {
    videoRenderJobId: job.id,
    status: "QUEUED",
  });
  assert.equal(editionFailure.data.status, "FAILED");
  assert.equal(editionFailure.data.errorCode, "RETRY_LIMIT_EXCEEDED");
  assert.equal(editionFailure.data.completedAt, null);
  assert.equal(editionFailure.data.leaseOwner, null);
  assert.equal(editionFailure.data.leaseExpiresAt, null);
  assert.equal(editionFailure.data.heartbeatAt, null);
});
test("demo render claim is restricted to the exact job and project", async () => {
  const candidate = {
    id: "demo-job",
    projectId: "demo-project",
    status: "QUEUED",
    attemptCount: 0,
    maxAttempts: 3,
    startedAt: null,
  };
  const discoveryFilters = [];
  let claimFilter = null;
  let findManyCall = 0;

  const tx = {
    videoRenderJob: {
      async findMany({ where }) {
        discoveryFilters.push(where);
        findManyCall += 1;
        return findManyCall === 1 ? [] : [candidate];
      },
      async updateMany({ where }) {
        claimFilter = where;
        return { count: 0 };
      },
    },
  };
  const prismaClient = {
    async $transaction(callback) {
      return callback(tx);
    },
  };

  const claimed = await claimNextVideoRenderJob({
    workerId: "demo-worker",
    projectId: "demo-project",
    jobId: "demo-job",
    leaseSeconds: 120,
    prismaClient,
  });

  assert.equal(claimed, null);
  assert.equal(discoveryFilters.length, 2);
  for (const filter of discoveryFilters) {
    assert.equal(filter.projectId, "demo-project");
    assert.equal(filter.id, "demo-job");
  }
  assert.equal(claimFilter.projectId, "demo-project");
  assert.equal(claimFilter.id, "demo-job");
});


test("genuine render failure increments attempts only for the current unexpired lease owner", async () => {
  let updateArgs = null;

  const prismaClient = {
    videoRenderJob: {
      async updateMany(args) {
        updateArgs = args;
        return { count: 1 };
      },
    },
  };

  const recorded = await recordVideoRenderJobFailure({
    jobId: "job-failed",
    workerId: "worker-current",
    errorMessage: "Segment rendering failed.",
    prismaClient,
  });

  assert.equal(recorded, true);
  assert.equal(updateArgs.where.id, "job-failed");
  assert.equal(updateArgs.where.leaseOwner, "worker-current");
  assert.deepEqual(updateArgs.where.status.in, [
    "CLAIMED",
    "RENDERING",
    "ASSEMBLING",
    "UPLOADING",
  ]);
  assert.ok(updateArgs.where.leaseExpiresAt.gt instanceof Date);
  assert.equal(updateArgs.data.attemptCount.increment, 1);
  assert.equal(updateArgs.data.errorCode, "VIDEO_RENDER_ATTEMPT_FAILED");
  assert.equal(updateArgs.data.errorMessage, "Segment rendering failed.");
});