import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  LIVE_NEWS_EDITION_HOURS,
  LIVE_NEWS_TIMEZONE,
  lagosDateParts,
  lagosLocalHourToInstant,
  placeEligibleLiveNewsCommercial,
  prepareJunadosBulletin,
  decideNewsEditionApproval,
  parseRss,
  normalizedDedupeKey,
} from "./live-news.service.js";
import { completeLinkedNewsEdition } from "./live-news.service.js";

test("Live News schedule uses the twelve mandatory Africa/Lagos edition hours", () => {
  assert.deepEqual(LIVE_NEWS_EDITION_HOURS, [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22]);
  assert.equal(LIVE_NEWS_TIMEZONE, "Africa/Lagos");
});

test("Lagos date parts are timezone-derived rather than browser or server timezone-derived", () => {
  const parts = lagosDateParts(new Date("2026-11-27T23:30:00.000Z"));
  assert.deepEqual(parts, { year: 2026, month: 11, day: 28 });
});

test("Lagos local edition hours map to the correct UTC instants", () => {
  assert.equal(lagosLocalHourToInstant({ year: 2026, month: 11, day: 27, hour: 0 }).toISOString(), "2026-11-26T23:00:00.000Z");
  assert.equal(lagosLocalHourToInstant({ year: 2026, month: 11, day: 27, hour: 22 }).toISOString(), "2026-11-27T21:00:00.000Z");
});

test("Danjuma commercial placement requires both campaign and policy approval", async () => {
  let campaignQuery;
  const prismaClient = {
    commercialPlacement: { findFirst: async () => null },
    commercialCampaign: {
      findFirst: async ({ where }) => {
        campaignQuery = where;
        return null;
      },
    },
  };
  const result = await placeEligibleLiveNewsCommercial({
    organizationId: "org",
    workspaceId: "workspace",
    editionId: "edition",
    prismaClient,
  });
  assert.equal(campaignQuery.organizationId, "org");
  assert.equal(campaignQuery.workspaceId, "workspace");
  assert.equal(campaignQuery.status, "APPROVED");
  assert.equal(campaignQuery.policyStatus, "APPROVED");
  assert.deepEqual(result, { placed: false, reason: "NO_ELIGIBLE_APPROVED_COMMERCIAL", commercialAssetIds: [], commercialDurationSeconds: 0 });
});

test("Danjuma reuses the original approved placement and its saved duration on retry", async () => {
  let campaignQuery;
  let upsertCalled = false;
  let auditCalled = false;
  const prismaClient = {
    commercialPlacement: {
      findFirst: async () => ({
        id: "placement-1",
        campaignId: "original-campaign",
        scheduledDurationSeconds: 30,
      }),
      upsert: async () => { upsertCalled = true; },
    },
    commercialCampaign: {
      findFirst: async ({ where }) => {
        campaignQuery = where;
        return {
          id: "original-campaign",
          creativeAssetId: "asset-1",
          advertiserName: "Original Advertiser",
        };
      },
    },
    mediaAsset: {
      findFirst: async () => ({ id: "asset-1" }),
    },
    newsAgentAction: {
      create: async () => { auditCalled = true; },
    },
  };

  const result = await placeEligibleLiveNewsCommercial({
    organizationId: "org-1",
    workspaceId: "workspace-1",
    editionId: "edition-1",
    prismaClient,
    assetInspector: async () => [{
      id: "asset-1",
      durationSeconds: 30,
      assetSha256: "test-hash",
    }],
  });

  assert.equal(campaignQuery.id, "original-campaign");
  assert.equal(campaignQuery.status, "APPROVED");
  assert.equal(campaignQuery.policyStatus, "APPROVED");
  assert.equal(result.placed, true);
  assert.equal(result.reused, true);
  assert.equal(result.campaignId, "original-campaign");
  assert.equal(result.advertiserName, "Original Advertiser");
  assert.equal(result.commercialDurationSeconds, 30);
  assert.equal(upsertCalled, false);
  assert.equal(auditCalled, false);
});

test("Danjuma does not substitute another campaign when the original placement is ineligible", async () => {
  let campaignQuery;
  let creativeLookupCalled = false;
  let upsertCalled = false;
  const prismaClient = {
    commercialPlacement: {
      findFirst: async () => ({
        id: "placement-1",
        campaignId: "original-campaign",
        scheduledDurationSeconds: 30,
      }),
      upsert: async () => { upsertCalled = true; },
    },
    commercialCampaign: {
      findFirst: async ({ where }) => {
        campaignQuery = where;
        return null;
      },
    },
    mediaAsset: {
      findFirst: async () => {
        creativeLookupCalled = true;
        return { id: "replacement-asset" };
      },
    },
  };

  const result = await placeEligibleLiveNewsCommercial({
    organizationId: "org-1",
    workspaceId: "workspace-1",
    editionId: "edition-1",
    prismaClient,
  });

  assert.equal(campaignQuery.id, "original-campaign");
  assert.equal(result.placed, false);
  assert.equal(result.reason, "EXISTING_COMMERCIAL_PLACEMENT_NOT_ELIGIBLE");
  assert.equal(creativeLookupCalled, false);
  assert.equal(upsertCalled, false);
});
test("Danjuma rejects a retry when the original creative duration has changed", async () => {
  let upsertCalled = false;
  let auditCalled = false;
  const prismaClient = {
    commercialPlacement: {
      findFirst: async () => ({
        id: "placement-1",
        campaignId: "original-campaign",
        scheduledDurationSeconds: 30,
      }),
      upsert: async () => { upsertCalled = true; },
    },
    commercialCampaign: {
      findFirst: async () => ({
        id: "original-campaign",
        creativeAssetId: "asset-1",
        advertiserName: "Original Advertiser",
      }),
    },
    mediaAsset: {
      findFirst: async () => ({ id: "asset-1" }),
    },
    newsAgentAction: {
      create: async () => { auditCalled = true; },
    },
  };

  const result = await placeEligibleLiveNewsCommercial({
    organizationId: "org-1",
    workspaceId: "workspace-1",
    editionId: "edition-1",
    prismaClient,
    assetInspector: async () => [{
      id: "asset-1",
      durationSeconds: 31,
      assetSha256: "changed-hash",
    }],
  });

  assert.equal(result.placed, false);
  assert.equal(result.reason, "EXISTING_COMMERCIAL_DURATION_CHANGED");
  assert.deepEqual(result.commercialAssetIds, []);
  assert.equal(result.commercialDurationSeconds, 0);
  assert.equal(upsertCalled, false);
  assert.equal(auditCalled, false);
});
test("RSS parser preserves title, link and publication metadata for real feed items", () => {
  const items = parseRss(`
    <rss><channel><item>
      <title>Test authorised headline</title>
      <link>https://example.org/story/1</link>
      <pubDate>Thu, 27 Nov 2026 12:00:00 GMT</pubDate>
      <description>Test source summary</description>
    </item></channel></rss>
  `);
  assert.equal(items.length, 1);
  assert.equal(items[0].title, "Test authorised headline");
  assert.equal(items[0].link, "https://example.org/story/1");
  assert.equal(items[0].description, "Test source summary");
  assert.equal(items[0].originalPublishedAt.toISOString(), "2026-11-27T12:00:00.000Z");
});

test("story dedupe keys normalize repeated headline punctuation and spacing", () => {
  assert.equal(
    normalizedDedupeKey("Breaking News: Lagos!"),
    normalizedDedupeKey("breaking news lagos")
  );
});

function makeBulletinTestClient({ edition, stories = [] }) {
  const auditActions = [];
  let storyQueryCount = 0;

  const tx = {
    newsEdition: {
      findFirst: async () => edition,
      updateMany: async ({ data }) => {
        Object.assign(edition, data);
        return { count: 1 };
      },
    },
    newsStory: {
      findMany: async () => {
        storyQueryCount += 1;
        return stories;
      },
    },
  };

  return {
    auditActions,
    get storyQueryCount() {
      return storyQueryCount;
    },
    $transaction: async (callback) => callback(tx),
    newsAgentAction: {
      create: async ({ data }) => {
        auditActions.push(data);
        return data;
      },
    },
  };
}

test("Junados saves a deterministic story snapshot and SHA-256 fingerprint", async () => {
  const edition = {
    id: "edition-1",
    approvalStatus: "PENDING",
    storySnapshot: null,
    storySnapshotSha256: null,
    bulletinScript: null,
  };
  const stories = [{
    id: "story-1",
    title: "Verified headline",
    summary: "Verified story summary",
    sourceUrl: "https://example.org/story",
    subject: "Business",
    geography: "Lagos",
    importance: 8,
    isBreaking: true,
    originalPublishedAt: new Date("2026-11-28T06:00:00.000Z"),
    updatedAtSource: null,
    ingestedAt: new Date("2026-11-28T06:10:00.000Z"),
    verificationEvidence: { checked: true },
    confidence: 95,
    approvedAt: new Date("2026-11-28T06:15:00.000Z"),
    approvedById: "reviewer-1",
    source: {
      id: "source-1",
      name: "Example News",
      sourceUrl: "https://example.org",
      sourceType: "RSS",
    },
  }];
  const prismaClient = makeBulletinTestClient({ edition, stories });

  const result = await prepareJunadosBulletin({
    organizationId: "org-1",
    workspaceId: "workspace-1",
    editionId: "edition-1",
    prismaClient,
  });

  assert.equal(result.held, false);
  assert.equal(result.alreadyPrepared, false);
  assert.equal(result.storyCount, 1);
  assert.match(result.storySnapshotSha256, /^[a-f0-9]{64}$/);
  assert.equal(edition.storySnapshot[0].id, "story-1");
  assert.match(edition.bulletinScript, /Verified story summary/);
  assert.equal(prismaClient.auditActions[0].action, "BULLETIN_SCRIPT_PREPARED");
});

test("Junados reuses an existing immutable bulletin without querying stories again", async () => {
  const edition = {
    id: "edition-2",
    approvalStatus: "PENDING",
    storySnapshot: [{ id: "original-story" }],
    storySnapshotSha256: "a".repeat(64),
    bulletinScript: "Previously prepared bulletin",
  };
  const prismaClient = makeBulletinTestClient({ edition });

  const result = await prepareJunadosBulletin({
    organizationId: "org-1",
    workspaceId: "workspace-1",
    editionId: "edition-2",
    prismaClient,
  });

  assert.equal(result.alreadyPrepared, true);
  assert.equal(result.script, "Previously prepared bulletin");
  assert.equal(prismaClient.storyQueryCount, 0);
  assert.equal(prismaClient.auditActions.length, 0);
});

test("Junados holds an edition when there are no approved stories", async () => {
  const edition = {
    id: "edition-3",
    approvalStatus: "PENDING",
    storySnapshot: null,
    storySnapshotSha256: null,
    bulletinScript: null,
  };
  const prismaClient = makeBulletinTestClient({ edition, stories: [] });

  const result = await prepareJunadosBulletin({
    organizationId: "org-1",
    workspaceId: "workspace-1",
    editionId: "edition-3",
    prismaClient,
  });

  assert.equal(result.held, true);
  assert.equal(result.reason, "NO VERIFIED NEWS");
  assert.equal(edition.storySnapshot, null);
  assert.equal(prismaClient.auditActions[0].action, "BULLETIN_HELD");
});
function makeDecisionTestClient(edition) {
  const auditRecords = [];
  const tx = {
    newsEdition: {
      findFirst: async () => edition,
      updateMany: async ({ where, data }) => {
        if (edition.approvalStatus !== where.approvalStatus) return { count: 0 };
        Object.assign(edition, data);
        return { count: 1 };
      },
    },
    auditLog: {
      create: async ({ data }) => {
        auditRecords.push(data);
        return data;
      },
    },
  };

  return {
    auditRecords,
    $transaction: async (callback) => callback(tx),
  };
}

test("edition approval records the authenticated approver and audit record", async () => {
  const snapshot = [{ id: "story-approval-1", title: "Verified story" }];
  const hash = createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");
  const edition = {
    id: "edition-approval-1",
    approvalStatus: "PENDING",
    storySnapshot: snapshot,
    storySnapshotSha256: hash,
    bulletinScript: "Prepared bulletin",
  };
  const prismaClient = makeDecisionTestClient(edition);

  const result = await decideNewsEditionApproval({
    organizationId: "org-1",
    workspaceId: "workspace-1",
    editionId: edition.id,
    userId: "real-reviewer-1",
    decision: "APPROVED",
    note: "Editorially approved",
    prismaClient,
  });

  assert.equal(result.approvalStatus, "APPROVED");
  assert.equal(result.approvedById, "real-reviewer-1");
  assert.ok(result.approvedAt instanceof Date);
  assert.equal(prismaClient.auditRecords.length, 1);
  assert.equal(prismaClient.auditRecords[0].action, "NEWS_EDITION_APPROVED");
  assert.equal(prismaClient.auditRecords[0].userId, "real-reviewer-1");
});

test("edition rejection is allowed before bulletin preparation", async () => {
  const edition = {
    id: "edition-rejection-1",
    approvalStatus: "PENDING",
    storySnapshot: null,
    storySnapshotSha256: null,
    bulletinScript: null,
  };
  const prismaClient = makeDecisionTestClient(edition);

  const result = await decideNewsEditionApproval({
    organizationId: "org-1",
    workspaceId: "workspace-1",
    editionId: edition.id,
    userId: "real-reviewer-2",
    decision: "REJECTED",
    note: "Do not proceed with this edition",
    prismaClient,
  });

  assert.equal(result.approvalStatus, "REJECTED");
  assert.equal(result.rejectedById, "real-reviewer-2");
  assert.ok(result.rejectedAt instanceof Date);
  assert.equal(prismaClient.auditRecords[0].action, "NEWS_EDITION_REJECTED");
});

test("edition approval refuses an altered story snapshot", async () => {
  const edition = {
    id: "edition-tampered-1",
    approvalStatus: "PENDING",
    storySnapshot: [{ id: "story-original" }],
    storySnapshotSha256: "0".repeat(64),
    bulletinScript: "Prepared bulletin",
  };
  const prismaClient = makeDecisionTestClient(edition);

  await assert.rejects(
    decideNewsEditionApproval({
      organizationId: "org-1",
      workspaceId: "workspace-1",
      editionId: edition.id,
      userId: "real-reviewer-3",
      decision: "APPROVED",
      prismaClient,
    }),
    /integrity check/
  );

  assert.equal(edition.approvalStatus, "PENDING");
  assert.equal(prismaClient.auditRecords.length, 0);
});

test("edition approval refuses an unprepared bulletin", async () => {
  const edition = {
    id: "edition-unprepared-1",
    approvalStatus: "PENDING",
    storySnapshot: null,
    storySnapshotSha256: null,
    bulletinScript: null,
  };
  const prismaClient = makeDecisionTestClient(edition);

  await assert.rejects(
    decideNewsEditionApproval({
      organizationId: "org-1",
      workspaceId: "workspace-1",
      editionId: edition.id,
      userId: "real-reviewer-4",
      decision: "APPROVED",
      prismaClient,
    }),
    /prepare the bulletin/
  );

  assert.equal(edition.approvalStatus, "PENDING");
  assert.equal(prismaClient.auditRecords.length, 0);
});


test("Danjuma rejects a commercial creative longer than 180 seconds", async () => {
  let campaignQuery;
  let placementAttempted = false;

  const prismaClient = {
    commercialPlacement: { findFirst: async () => null },
    commercialCampaign: {
      findFirst: async ({ where }) => {
        campaignQuery = where;
        return {
          id: "campaign-1",
          creativeAssetId: "asset-1",
          advertiserName: "Test Advertiser",
        };
      },
    },
    mediaAsset: {
      findFirst: async () => ({ id: "asset-1" }),
    },
    commercialPlacement: {
      findFirst: async () => null,
      upsert: async () => {
        placementAttempted = true;
        throw new Error("Overlength creative must not be placed.");
      },
    },
  };

  const result = await placeEligibleLiveNewsCommercial({
    organizationId: "org-1",
    workspaceId: "workspace-1",
    editionId: "edition-1",
    prismaClient,
    assetInspector: async () => [
      {
        id: "asset-1",
        durationSeconds: 181,
        assetSha256: "test-hash",
      },
    ],
  });

  assert.equal(campaignQuery.status, "APPROVED");
  assert.equal(campaignQuery.policyStatus, "APPROVED");
  assert.deepEqual(result, {
    placed: false,
    reason: "COMMERCIAL_EXCEEDS_180_SECOND_LIMIT",
    commercialAssetIds: [],
    commercialDurationSeconds: 0,
  });
  assert.equal(placementAttempted, false);
});

test("linked Live News edition is completed with the registered final asset and actual durations", async () => {
  let updateArgs;
  const prismaClient = {
    newsEdition: {
      updateMany: async (args) => {
        updateArgs = args;
        return { count: 1 };
      },
    },
  };

  const job = {
    id: "render-job-live-news",
    programmeDurationSeconds: 1020,
    commercialDurationSeconds: 180,
  };
  const asset = { id: "final-bulletin-asset" };
  const finalVideo = { metadata: { durationInSeconds: 1200 } };

  const result = await completeLinkedNewsEdition({
    job,
    asset,
    finalVideo,
    prismaClient,
  });

  assert.equal(result.count, 1);
  assert.deepEqual(updateArgs.where, {
    videoRenderJobId: job.id,
    status: "QUEUED",
  });
  assert.equal(updateArgs.data.status, "COMPLETED");
  assert.equal(updateArgs.data.actualNewsDurationSeconds, 1020);
  assert.equal(updateArgs.data.actualCommercialDurationSeconds, 180);
  assert.equal(updateArgs.data.finalRenderedDurationSeconds, 1200);
  assert.equal(updateArgs.data.bulletinMediaAssetId, asset.id);
  assert.equal(updateArgs.data.errorCode, null);
  assert.equal(updateArgs.data.errorMessage, null);
  assert.ok(updateArgs.data.completedAt instanceof Date);
});