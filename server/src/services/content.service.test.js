import assert from "node:assert/strict";
import test from "node:test";

import { publishContent } from "./content.service.js";

const identity = {
  organizationId: "org-1",
  workspaceId: "workspace-1",
  contentId: "content-1",
  publishedById: "user-1",
};

function makeProductionFixture(overrides = {}) {
  const project = { id: "project-1" };

  const job = {
    id: "job-1",
    status: "COMPLETED",
    totalSegments: 45,
    completedSegments: 45,
    outputStorageKey: "org/org-1/production/output.mp4",
    outputSizeBytes: 1200n,
    outputSha256: "a".repeat(64),
    outputMediaAssetId: "asset-1",
    ...overrides.job,
  };

  const asset = {
    id: "asset-1",
    organizationId: "org-1",
    workspaceId: "workspace-1",
    status: "AVAILABLE",
    mimeType: "video/mp4",
    storageKey: job.outputStorageKey,
    sizeBytes: job.outputSizeBytes,
    ...overrides.asset,
  };

  const handoff = overrides.handoff === undefined
    ? { metadata: { projectId: "project-1", jobId: "job-1" } }
    : overrides.handoff;

  const calls = {
    project: 0,
    job: 0,
    asset: 0,
    update: 0,
    auditCreate: [],
  };

  const tx = {
    auditLog: {
      async findFirst(args) {
        assert.equal(args.where.organizationId, identity.organizationId);
        assert.equal(args.where.workspaceId, identity.workspaceId);
        assert.equal(args.where.resource, "Content");
        assert.equal(args.where.resourceId, identity.contentId);
        assert.equal(args.where.action, "CONTENT_PRODUCTION_SUBMITTED");
        return handoff;
      },
      async create(args) {
        calls.auditCreate.push(args);
        return args.data;
      },
    },
    videoProject: {
      async findFirst(args) {
        calls.project += 1;
        assert.deepEqual(args.where, {
          id: "project-1",
          organizationId: identity.organizationId,
          workspaceId: identity.workspaceId,
        });
        return overrides.project === null ? null : project;
      },
    },
    videoRenderJob: {
      async findFirst(args) {
        calls.job += 1;
        assert.equal(args.where.id, "job-1");
        assert.equal(args.where.projectId, project.id);
        return overrides.job === null ? null : job;
      },
    },
    mediaAsset: {
      async findFirst(args) {
        calls.asset += 1;
        assert.deepEqual(args.where, {
          id: job.outputMediaAssetId,
          organizationId: identity.organizationId,
          workspaceId: identity.workspaceId,
        });
        return overrides.asset === null ? null : asset;
      },
    },
    content: {
      async updateMany(args) {
        calls.update += 1;
        assert.deepEqual(args.where, {
          id: identity.contentId,
          organizationId: identity.organizationId,
          workspaceId: identity.workspaceId,
          status: "APPROVED",
        });
        return { count: 1 };
      },
      async findFirst(args) {
        assert.deepEqual(args.where, {
          id: identity.contentId,
          organizationId: identity.organizationId,
          workspaceId: identity.workspaceId,
        });
        return {
          id: identity.contentId,
          organizationId: identity.organizationId,
          workspaceId: identity.workspaceId,
          status: "PUBLISHED",
          publishedAt: new Date("2026-12-11T00:00:00.000Z"),
          mediaAssets: [],
          mediaAttachments: [],
        };
      },
    },
  };

  const prismaClient = {
    ...tx,
    async $transaction(callback) {
      return callback(tx);
    },
  };

  return { prismaClient, calls, job, asset };
}

async function assertPublicationBlocked(fixture) {
  await assert.rejects(
    publishContent(
      identity.organizationId,
      identity.workspaceId,
      identity.contentId,
      identity.publishedById,
      fixture.prismaClient
    ),
    (error) => error.statusCode === 409
  );

  assert.equal(fixture.calls.update, 0);
  assert.equal(fixture.calls.auditCreate.length, 0);
}

test("publishes approved content that has no production handoff", async () => {
  const fixture = makeProductionFixture({ handoff: null });

  const result = await publishContent(
    identity.organizationId,
    identity.workspaceId,
    identity.contentId,
    identity.publishedById,
    fixture.prismaClient
  );

  assert.equal(result.status, "PUBLISHED");
  assert.equal(fixture.calls.project, 0);
  assert.equal(fixture.calls.job, 0);
  assert.equal(fixture.calls.asset, 0);
  assert.equal(fixture.calls.update, 1);
  assert.equal(fixture.calls.auditCreate.length, 1);
  assert.equal(
    fixture.calls.auditCreate[0].data.action,
    "CONTENT_PUBLISHED"
  );
});

test("blocks publication while the production render is queued", async () => {
  const fixture = makeProductionFixture({
    job: { status: "QUEUED" },
  });

  await assertPublicationBlocked(fixture);
  assert.equal(fixture.calls.project, 1);
  assert.equal(fixture.calls.job, 1);
  assert.equal(fixture.calls.asset, 0);
});

test("blocks publication when completed segments do not match total segments", async () => {
  const fixture = makeProductionFixture({
    job: { completedSegments: 44 },
  });

  await assertPublicationBlocked(fixture);
  assert.equal(fixture.calls.asset, 0);
});

test("blocks publication when production output checksum is invalid", async () => {
  const fixture = makeProductionFixture({
    job: { outputSha256: "not-a-valid-checksum" },
  });

  await assertPublicationBlocked(fixture);
  assert.equal(fixture.calls.asset, 0);
});

test("blocks publication when the completed output asset is missing", async () => {
  const fixture = makeProductionFixture({ asset: null });

  await assertPublicationBlocked(fixture);
  assert.equal(fixture.calls.asset, 1);
});

test("blocks publication when the output asset is unavailable", async () => {
  const fixture = makeProductionFixture({
    asset: { status: "PENDING_UPLOAD" },
  });

  await assertPublicationBlocked(fixture);
});

test("blocks publication when the output asset is not a video", async () => {
  const fixture = makeProductionFixture({
    asset: { mimeType: "image/png" },
  });

  await assertPublicationBlocked(fixture);
});

test("blocks publication when output asset storage key or size differs", async () => {
  for (const asset of [
    { storageKey: "org/org-1/production/different.mp4" },
    { sizeBytes: 999n },
  ]) {
    const fixture = makeProductionFixture({ asset });
    await assertPublicationBlocked(fixture);
  }
});

test("blocks publication when the production handoff metadata is incomplete", async () => {
  const fixture = makeProductionFixture({
    handoff: { metadata: { projectId: "project-1" } },
  });

  await assertPublicationBlocked(fixture);
  assert.equal(fixture.calls.project, 0);
});

test("publishes only after a completed render and matching available video asset", async () => {
  const fixture = makeProductionFixture();

  const result = await publishContent(
    identity.organizationId,
    identity.workspaceId,
    identity.contentId,
    identity.publishedById,
    fixture.prismaClient
  );

  assert.equal(result.status, "PUBLISHED");
  assert.equal(fixture.calls.project, 1);
  assert.equal(fixture.calls.job, 1);
  assert.equal(fixture.calls.asset, 1);
  assert.equal(fixture.calls.update, 1);
  assert.equal(fixture.calls.auditCreate.length, 1);

  const audit = fixture.calls.auditCreate[0].data;
  assert.equal(audit.action, "CONTENT_PUBLISHED");
  assert.equal(audit.resource, "Content");
  assert.equal(audit.resourceId, identity.contentId);
  assert.equal(audit.organizationId, identity.organizationId);
  assert.equal(audit.workspaceId, identity.workspaceId);
  assert.equal(audit.userId, identity.publishedById);
});
