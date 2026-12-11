import test from "node:test";
import assert from "node:assert/strict";
import { assertActorAssetsConsent } from "./actor-consent.service.js";

test("actor consent permits an active, non-expired image scope", async () => {
  const now = new Date();
  const prismaClient = {
    actorAsset: {
      findMany: async () => [{
        id: "asset-link",
        mediaAsset: { id: "media-1", mimeType: "image/jpeg" },
        consents: [{
          status: "ACTIVE",
          signatureVerified: true,
          signerName: "Test Signer",
          signerIdentityRef: "verified-id-1",
          revokedAt: null,
          signedAt: new Date(now.valueOf() - 1000),
          expiresAt: new Date(now.valueOf() + 60_000),
          actorAssetId: "asset-link",
          permitsImageUse: true,
          permitsRecordedVoice: false,
          permitsAiVoiceCloning: false,
          permitsCommercialUse: false,
        }],
      }],
    },
  };
  await assertActorAssetsConsent({
    organizationId: "org",
    workspaceId: "workspace",
    mediaAssetIds: ["media-1"],
    prismaClient,
  });
});

test("missing or expired actor consent blocks production", async () => {
  const now = new Date();
  const prismaClient = {
    actorAsset: {
      findMany: async () => [{
        id: "asset-link",
        mediaAsset: { id: "media-1", mimeType: "image/jpeg" },
        consents: [{
          status: "ACTIVE",
          signatureVerified: true,
          signerName: "Test Signer",
          signerIdentityRef: "verified-id-1",
          revokedAt: null,
          signedAt: new Date(now.valueOf() - 2000),
          expiresAt: new Date(now.valueOf() - 1000),
          actorAssetId: "asset-link",
          permitsImageUse: true,
          permitsRecordedVoice: false,
          permitsAiVoiceCloning: false,
          permitsCommercialUse: false,
        }],
      }],
    },
  };
  await assert.rejects(
    assertActorAssetsConsent({
      organizationId: "org",
      workspaceId: "workspace",
      mediaAssetIds: ["media-1"],
      prismaClient,
    }),
    /missing, expired, revoked/
  );
});

test("revoked and missing signature verification block production", async () => {
  const prismaClient = {
    actorAsset: {
      findMany: async () => [{
        id: "asset-link",
        mediaAsset: { id: "media-1", mimeType: "image/jpeg" },
        consents: [{
          status: "REVOKED",
          signatureVerified: true,
          signerName: "Test Signer",
          signerIdentityRef: "verified-id-1",
          revokedAt: new Date(),
          signedAt: new Date(Date.now() - 1000),
          expiresAt: null,
          actorAssetId: "asset-link",
          permitsImageUse: true,
          permitsRecordedVoice: false,
          permitsAiVoiceCloning: false,
          permitsCommercialUse: false,
        }],
      }],
    },
  };
  await assert.rejects(
    assertActorAssetsConsent({
      organizationId: "org",
      workspaceId: "workspace",
      mediaAssetIds: ["media-1"],
      prismaClient,
    }),
    /missing, expired, revoked/
  );
});

test("actor identity cannot bypass consent by omitting ActorAsset", async () => {
  const prismaClient = {
    actorAsset: {
      findMany: async () => [],
    },
  };
  await assert.rejects(
    assertActorAssetsConsent({
      organizationId: "org",
      workspaceId: "workspace",
      mediaAssetIds: ["media-1"],
      requiredActorAssetIds: ["missing-actor-asset"],
      prismaClient,
    }),
    /actor asset identity/
  );
});
