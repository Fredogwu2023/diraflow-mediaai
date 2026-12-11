import assert from "node:assert/strict";
import test from "node:test";

import { setMediaAssetAdvertisement } from "./media-asset.service.js";

const scope = {
  organizationId: "organization-1",
  workspaceId: "workspace-1",
};

function makeAsset(overrides = {}) {
  return {
    id: "asset-1",
    ...scope,
    originalFilename: "creative.mp4",
    mimeType: "video/mp4",
    sizeBytes: 1200n,
    status: "AVAILABLE",
    isAdvertisement: false,
    content: {
      ...scope,
      status: "APPROVED",
    },
    ...overrides,
  };
}

function createPrismaDouble(asset) {
  let current = asset;
  const mediaAsset = {
    async findFirst({ where }) {
      if (
        current.id !== where.id ||
        current.organizationId !== where.organizationId ||
        current.workspaceId !== where.workspaceId
      ) {
        return null;
      }
      return { ...current, content: current.content && { ...current.content } };
    },
    async updateMany({ where, data }) {
      if (
        current.id !== where.id ||
        current.organizationId !== where.organizationId ||
        current.workspaceId !== where.workspaceId ||
        current.mimeType !== where.mimeType ||
        current.status !== where.status ||
        current.isAdvertisement !== where.isAdvertisement
      ) {
        return { count: 0 };
      }
      const approval = where.content?.is;
      if (
        approval &&
        (
          current.content?.status !== approval.status ||
          current.content?.organizationId !== approval.organizationId ||
          current.content?.workspaceId !== approval.workspaceId
        )
      ) {
        return { count: 0 };
      }
      current = { ...current, ...data };
      return { count: 1 };
    },
  };

  return { mediaAsset, get asset() { return current; } };
}

test("marks and unmarks an eligible approved video asset", async () => {
  const prismaClient = createPrismaDouble(makeAsset());
  const marked = await setMediaAssetAdvertisement({
    assetId: "asset-1",
    isAdvertisement: true,
    ...scope,
    prismaClient,
  });

  assert.equal(marked.isAdvertisement, true);
  assert.equal(prismaClient.asset.isAdvertisement, true);

  const unmarked = await setMediaAssetAdvertisement({
    assetId: "asset-1",
    isAdvertisement: false,
    ...scope,
    prismaClient,
  });

  assert.equal(unmarked.isAdvertisement, false);
  assert.equal(prismaClient.asset.isAdvertisement, false);
});

test("allows removing an advertisement flag after the video is no longer eligible", async () => {
  const prismaClient = createPrismaDouble(makeAsset({
    status: "DELETED",
    isAdvertisement: true,
    content: { ...scope, status: "DRAFT" },
  }));
  const unmarked = await setMediaAssetAdvertisement({
    assetId: "asset-1",
    isAdvertisement: false,
    ...scope,
    prismaClient,
  });

  assert.equal(unmarked.isAdvertisement, false);
  assert.equal(prismaClient.asset.isAdvertisement, false);
});

test("does not allow marking unavailable, unapproved, or non-video assets", async () => {
  const invalidAssets = [
    makeAsset({ status: "FAILED" }),
    makeAsset({ content: { ...scope, status: "DRAFT" } }),
    makeAsset({ mimeType: "image/png" }),
    makeAsset({ content: null }),
  ];

  for (const asset of invalidAssets) {
    await assert.rejects(
      setMediaAssetAdvertisement({
        assetId: asset.id,
        isAdvertisement: true,
        ...scope,
        prismaClient: createPrismaDouble(asset),
      }),
      (error) => error.statusCode === 400,
    );
  }
});

test("does not reveal or update an asset in another organisation or workspace", async () => {
  const foreignAsset = makeAsset({
    organizationId: "organization-2",
    workspaceId: "workspace-2",
    content: {
      organizationId: "organization-2",
      workspaceId: "workspace-2",
      status: "APPROVED",
    },
  });
  const prismaClient = createPrismaDouble(foreignAsset);

  await assert.rejects(
    setMediaAssetAdvertisement({
      assetId: foreignAsset.id,
      isAdvertisement: true,
      ...scope,
      prismaClient,
    }),
    (error) => error.statusCode === 404,
  );
  assert.equal(prismaClient.asset.isAdvertisement, false);
});

test("requires a boolean classification value", async () => {
  await assert.rejects(
    setMediaAssetAdvertisement({
      assetId: "asset-1",
      isAdvertisement: "true",
      ...scope,
      prismaClient: createPrismaDouble(makeAsset()),
    }),
    (error) => error.statusCode === 400,
  );
});
