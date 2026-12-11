import assert from "node:assert/strict";
import test from "node:test";

import { syncContentMediaAttachments } from "./content-media-attachment.service.js";

function createPrismaDouble({ assets = [], attachments = [] } = {}) {
  const content = {
    id: "draft-1",
    organizationId: "org-1",
    workspaceId: "workspace-1",
    status: "DRAFT",
  };
  const mediaAttachments = [...attachments];
  const tx = {
    async $queryRaw() {
      return [{ id: content.id }];
    },
    content: {
      async findFirst({ where }) {
        return where.id === content.id &&
          where.organizationId === content.organizationId &&
          where.workspaceId === content.workspaceId &&
          where.status === content.status
          ? content
          : null;
      },
    },
    auditLog: {
      async findFirst() {
        return null;
      },
    },
    mediaAsset: {
      async findMany({ where }) {
        return assets.filter((asset) =>
          (!where.id?.in || where.id.in.includes(asset.id)) &&
          (!where.contentId || asset.contentId === where.contentId) &&
          (!where.organizationId || asset.organizationId === where.organizationId) &&
          (!where.workspaceId || asset.workspaceId === where.workspaceId) &&
          (!where.status || asset.status === where.status) &&
          (where.isAdvertisement === undefined ||
            asset.isAdvertisement === where.isAdvertisement) &&
          (!where.OR || where.OR.some((condition) =>
            asset.mimeType.startsWith(condition.mimeType.startsWith)
          ))
        );
      },
      async updateMany({ where, data }) {
        const matching = assets.filter((asset) =>
          where.id.in.includes(asset.id) &&
          asset.contentId === where.contentId &&
          asset.organizationId === where.organizationId &&
          asset.workspaceId === where.workspaceId
        );
        matching.forEach((asset) => Object.assign(asset, data));
        return { count: matching.length };
      },
    },
    contentMediaAttachment: {
      async deleteMany({ where }) {
        const matching = mediaAttachments.filter(
          (item) => item.contentId === where.contentId
        );
        matching.forEach((item) =>
          mediaAttachments.splice(mediaAttachments.indexOf(item), 1)
        );
        return { count: matching.length };
      },
      async createMany({ data }) {
        mediaAttachments.push(...data);
        return { count: data.length };
      },
      async findMany({ where }) {
        return mediaAttachments
          .filter((item) => item.contentId === where.contentId)
          .map((item) => ({
            ...item,
            mediaAsset: assets.find((asset) => asset.id === item.mediaAssetId),
          }));
      },
    },
  };

  return {
    ...tx,
    assets,
    mediaAttachments,
    async $transaction(callback) {
      return callback(tx);
    },
  };
}

function makeAsset(id, overrides = {}) {
  return {
    id,
    organizationId: "org-1",
    workspaceId: "workspace-1",
    contentId: null,
    originalFilename: `${id}.mp4`,
    mimeType: "video/mp4",
    sizeBytes: 1200n,
    storageKey: `org/org-1/workspace/workspace-1/${id}`,
    status: "AVAILABLE",
    isAdvertisement: false,
    content: null,
    ...overrides,
  };
}

const request = {
  contentId: "draft-1",
  organizationId: "org-1",
  workspaceId: "workspace-1",
  visualAssetIds: [],
  recordedVoiceAssetId: null,
  advertisementAssetIds: [],
  assetVerifier: async () => {},
};

const recordedVoiceInspector = async (asset) => ({
  durationFrames: 30 * 60 * 30,
  durationSeconds: 30 * 60,
  assetSizeBytes: Number(asset.sizeBytes),
  assetSha256: "a".repeat(64),
});

test("saves visual, recorded voice and approved advert attachments without duplicating assets", async () => {
  const assets = [
    makeAsset("visual-1", { mimeType: "image/png" }),
    makeAsset("voice-1", {
      mimeType: "audio/mpeg",
      originalFilename: "narration.mp3",
    }),
    makeAsset("ad-1", {
      isAdvertisement: true,
      contentId: "approved-content",
      content: {
        id: "approved-content",
        status: "APPROVED",
        organizationId: "org-1",
        workspaceId: "workspace-1",
      },
    }),
  ];
  const prismaClient = createPrismaDouble({ assets });
  const input = {
    ...request,
    visualAssetIds: ["visual-1"],
    recordedVoiceAssetId: "voice-1",
    advertisementAssetIds: ["ad-1"],
    prismaClient,
    recordedVoiceInspector,
  };

  await syncContentMediaAttachments(input);
  await syncContentMediaAttachments(input);

  assert.deepEqual(
    prismaClient.mediaAttachments.map((item) => item.role).sort(),
    ["ADVERTISEMENT", "RECORDED_VOICE", "VISUAL"]
  );
  assert.equal(prismaClient.mediaAttachments.length, 3);
  const voice = prismaClient.mediaAttachments.find(
    (item) => item.role === "RECORDED_VOICE"
  );
  assert.equal(voice.durationFrames, 30 * 60 * 30);
  assert.equal(voice.durationSeconds, 30 * 60);
  assert.equal(voice.assetSizeBytes, 1200n);
  assert.equal(voice.assetSha256, "a".repeat(64));
  assert.equal(prismaClient.assets.length, 3);
});

test("rejects unavailable, cross-workspace, unsupported and unapproved assets", async () => {
  const assets = [
    makeAsset("unavailable", { status: "PENDING_UPLOAD" }),
    makeAsset("cross-org", { organizationId: "other-org" }),
    makeAsset("invalid-audio", { mimeType: "audio/flac" }),
    makeAsset("ordinary-video"),
    makeAsset("unapproved-ad", {
      isAdvertisement: true,
      content: {
        id: "pending-content",
        status: "DRAFT",
        organizationId: "org-1",
        workspaceId: "workspace-1",
      },
    }),
  ];
  const prismaClient = createPrismaDouble({ assets });

  for (const invalid of [
    { visualAssetIds: ["unavailable"] },
    { visualAssetIds: ["cross-org"] },
    { recordedVoiceAssetId: "invalid-audio" },
    { advertisementAssetIds: ["ordinary-video"] },
    { advertisementAssetIds: ["unapproved-ad"] },
  ]) {
    await assert.rejects(
      syncContentMediaAttachments({
        ...request,
        ...invalid,
        prismaClient,
        recordedVoiceInspector,
      }),
      (error) => error.statusCode === 400
    );
    assert.equal(prismaClient.mediaAttachments.length, 0);
  }
});

test("detaching a direct visual removes only its content association", async () => {
  const original = makeAsset("legacy-visual", {
    contentId: "draft-1",
    mimeType: "image/png",
  });
  const prismaClient = createPrismaDouble({ assets: [original] });

  await syncContentMediaAttachments({
    ...request,
    visualAssetIds: ["legacy-visual"],
    prismaClient,
  });
  await syncContentMediaAttachments({ ...request, prismaClient });

  assert.equal(prismaClient.mediaAttachments.length, 0);
  assert.equal(prismaClient.assets.length, 1);
  assert.equal(prismaClient.assets[0].status, "AVAILABLE");
  assert.equal(prismaClient.assets[0].contentId, null);
});

test("rejects duplicate attachment IDs across media roles", async () => {
  await assert.rejects(
    syncContentMediaAttachments({
      ...request,
      visualAssetIds: ["same-asset"],
      advertisementAssetIds: ["same-asset"],
      prismaClient: createPrismaDouble(),
    }),
    (error) =>
      error.statusCode === 400 &&
      /cannot be attached to a draft more than once/.test(error.message)
  );
});
