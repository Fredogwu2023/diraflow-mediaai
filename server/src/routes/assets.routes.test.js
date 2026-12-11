import assert from "node:assert/strict";
import test from "node:test";

import { createRequirePermission } from "../middleware/authorization.middleware.js";
import {
  buildAssetListWhere,
  createAdvertisementClassificationHandler,
} from "./assets.routes.js";

test("video association search is scoped to available videos linked to approved workspace content", () => {
  assert.deepEqual(
    buildAssetListWhere(
      { organizationId: "organization-1", workspaceId: "workspace-1" },
      {
        search: "campaign",
        videoOnly: true,
        eligibleForAdvertisement: true,
      },
    ),
    {
      organizationId: "organization-1",
      workspaceId: "workspace-1",
      AND: [
        {
          OR: [
            {
              originalFilename: {
                contains: "campaign",
                mode: "insensitive",
              },
            },
            {
              content: {
                is: {
                  title: {
                    contains: "campaign",
                    mode: "insensitive",
                  },
                },
              },
            },
          ],
        },
        { mimeType: { startsWith: "video/" } },
        { status: "AVAILABLE" },
        {
          content: {
            is: {
              organizationId: "organization-1",
              workspaceId: "workspace-1",
              status: "APPROVED",
            },
          },
        },
      ],
    },
  );
});

function createAuthorizationDb(hasPermission) {
  return {
    organization: {
      async findFirst() {
        return { id: "organization-1", isActive: true };
      },
    },
    workspace: {
      async findFirst() {
        return { id: "workspace-1", organizationId: "organization-1", isActive: true };
      },
    },
    platformAdministrator: { async findFirst() { return null; } },
    organizationMember: {
      async findFirst() { return { userId: "user-1", organizationId: "organization-1" }; },
    },
    workspaceMember: {
      async findFirst() { return { userId: "user-1", workspaceId: "workspace-1" }; },
    },
    userRole: {
      async findFirst() {
        return hasPermission ? { role: { name: "Content Creator" } } : null;
      },
    },
  };
}

function createMediaAssetDb(asset) {
  let current = asset;
  let updateCalls = 0;
  return {
    mediaAsset: {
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
        updateCalls += 1;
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
        current = { ...current, ...data };
        return { count: 1 };
      },
    },
    get asset() { return current; },
    get updateCalls() { return updateCalls; },
  };
}

function makeAsset(overrides = {}) {
  return {
    id: "asset-1",
    organizationId: "organization-1",
    workspaceId: "workspace-1",
    originalFilename: "creative.mp4",
    mimeType: "video/mp4",
    sizeBytes: 1200n,
    status: "AVAILABLE",
    isAdvertisement: false,
    content: {
      organizationId: "organization-1",
      workspaceId: "workspace-1",
      status: "APPROVED",
    },
    ...overrides,
  };
}

async function invokeClassification({
  asset,
  hasPermission = true,
  requestedOrganizationId = "organization-1",
  requestedWorkspaceId = "workspace-1",
  isAdvertisement = true,
}) {
  const mediaAssetDb = createMediaAssetDb(asset);
  const handler = createAdvertisementClassificationHandler({
    prismaClient: mediaAssetDb,
  });
  const authorize = createRequirePermission(
    createAuthorizationDb(hasPermission)
  )("content.create");
  const req = {
    user: { id: "user-1" },
    headers: {
      "x-organization-id": requestedOrganizationId,
      "x-workspace-id": requestedWorkspaceId,
    },
    params: { id: asset.id },
    body: { isAdvertisement },
  };
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };

  await authorize(req, res, () => handler(req, res));
  return { res, mediaAssetDb };
}

test("authorized content creators can mark an approved video as an advertisement", async () => {
  const { res, mediaAssetDb } = await invokeClassification({
    asset: makeAsset(),
  });

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.asset.isAdvertisement, true);
  assert.equal(mediaAssetDb.asset.isAdvertisement, true);
  assert.equal(mediaAssetDb.updateCalls, 1);
});

test("users without content.create cannot mark advertisement assets", async () => {
  const { res, mediaAssetDb } = await invokeClassification({
    asset: makeAsset(),
    hasPermission: false,
  });

  assert.equal(res.statusCode, 403);
  assert.equal(mediaAssetDb.asset.isAdvertisement, false);
  assert.equal(mediaAssetDb.updateCalls, 0);
});

test("classification cannot update an asset from another organisation", async () => {
  const { res, mediaAssetDb } = await invokeClassification({
    asset: makeAsset({
      organizationId: "organization-2",
      workspaceId: "workspace-2",
      content: {
        organizationId: "organization-2",
        workspaceId: "workspace-2",
        status: "APPROVED",
      },
    }),
  });

  assert.equal(res.statusCode, 404);
  assert.equal(mediaAssetDb.asset.isAdvertisement, false);
  assert.equal(mediaAssetDb.updateCalls, 0);
});
