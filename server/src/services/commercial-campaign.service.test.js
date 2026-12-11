import test from "node:test";
import assert from "node:assert/strict";
import {
  createCommercialCampaign,
  reviewCommercialCampaignPolicy,
  approveCommercialCampaign,
} from "./commercial-campaign.service.js";

function makePrismaClient(initialCampaign = null) {
  const state = { campaign: initialCampaign ? { ...initialCampaign } : null };
  const audits = [];

  const tx = {
    commercialCampaign: {
      create: async ({ data }) => {
        state.campaign = { id: "campaign-1", ...data };
        return { ...state.campaign };
      },
      findFirst: async ({ where }) => {
        const item = state.campaign;
        if (
          !item ||
          item.id !== where.id ||
          item.organizationId !== where.organizationId ||
          item.workspaceId !== where.workspaceId
        ) return null;
        return { ...item };
      },
      updateMany: async ({ where, data }) => {
        const item = state.campaign;
        if (
          !item ||
          item.id !== where.id ||
          item.organizationId !== where.organizationId ||
          item.workspaceId !== where.workspaceId ||
          (where.policyStatus && item.policyStatus !== where.policyStatus) ||
          (where.status && item.status !== where.status)
        ) return { count: 0 };

        Object.assign(item, data);
        return { count: 1 };
      },
    },
    auditLog: {
      create: async ({ data }) => {
        audits.push(data);
        return data;
      },
    },
  };

  return {
    state,
    audits,
    $transaction: async (callback) => callback(tx),
  };
}

function campaignFixture(category = "GENERAL_COMMERCIAL") {
  return {
    id: "campaign-1",
    organizationId: "org-1",
    workspaceId: "workspace-1",
    advertisingCategory: category,
    advertiserType: "BUSINESS",
    policyStatus: "PENDING",
    status: "PENDING",
  };
}

const tenant = {
  organizationId: "org-1",
  workspaceId: "workspace-1",
  campaignId: "campaign-1",
  userId: "user-1",
};

test("historical advertising categories never override the reviewer's manual decision", async () => {
  for (const category of [
    "NIGERIAN_NATIONAL_POLITICAL",
    "RELIGIOUS_CAMPAIGN",
  ]) {
    for (const decision of ["APPROVED", "BLOCKED"]) {
      const prismaClient = makePrismaClient(campaignFixture(category));
      const reason = `Manual ${decision} decision after content and purpose review.`;

      const result = await reviewCommercialCampaignPolicy({
        ...tenant,
        decision,
        reason,
        prismaClient,
      });

      assert.equal(result.policyStatus, decision);
      assert.equal(result.policyReason, reason);
      assert.equal(prismaClient.audits.length, 1);
      assert.equal(
        prismaClient.audits[0].action,
        decision === "APPROVED"
          ? "COMMERCIAL_POLICY_APPROVED"
          : "COMMERCIAL_POLICY_BLOCKED"
      );
      assert.equal(prismaClient.audits[0].metadata.requestedDecision, decision);
      assert.equal(prismaClient.audits[0].metadata.actualDecision, decision);
      assert.equal(prismaClient.audits[0].metadata.advertisingCategory, category);
      assert.equal(prismaClient.audits[0].metadata.reason, reason);
    }
  }
});

test("general commercial campaign requires policy approval before final approval", async () => {
  const prismaClient = makePrismaClient(campaignFixture());

  await assert.rejects(
    approveCommercialCampaign({ ...tenant, prismaClient }),
    { statusCode: 409 }
  );

  const reviewed = await reviewCommercialCampaignPolicy({
    ...tenant,
    decision: "APPROVED",
    reason: "General commercial content passed policy review.",
    prismaClient,
  });

  assert.equal(reviewed.policyStatus, "APPROVED");

  const approved = await approveCommercialCampaign({
    ...tenant,
    prismaClient,
  });

  assert.equal(approved.policyStatus, "APPROVED");
  assert.equal(approved.status, "APPROVED");
  assert.equal(approved.approvedById, tenant.userId);
  assert.deepEqual(
    prismaClient.audits.map((entry) => entry.action),
    ["COMMERCIAL_POLICY_APPROVED", "COMMERCIAL_CAMPAIGN_APPROVED"]
  );
});

test("campaign submission forces both approval states to PENDING", async () => {
  const prismaClient = makePrismaClient();

  const created = await createCommercialCampaign({
    ...tenant,
    advertiserName: "Example Advertiser",
    name: "General campaign",
    creativeAssetId: "asset-1",
    advertiserType: "BUSINESS",
    advertisingPurpose: "Promote a general commercial service.",
    startsAt: "2026-12-01T09:00:00.000Z",
    endsAt: "2026-12-31T17:00:00.000Z",
    status: "APPROVED",
    policyStatus: "APPROVED",
    prismaClient,
    assetInspector: async ({ assetIds, organizationId, workspaceId }) => {
      assert.deepEqual(assetIds, ["asset-1"]);
      assert.equal(organizationId, tenant.organizationId);
      assert.equal(workspaceId, tenant.workspaceId);
      return [{ id: "asset-1" }];
    },
  });

  assert.equal(created.status, "PENDING");
  assert.equal(created.policyStatus, "PENDING");
  assert.equal(prismaClient.audits[0].action, "COMMERCIAL_CAMPAIGN_SUBMITTED");
  assert.equal(created.advertiserType, "BUSINESS");
  assert.equal(prismaClient.state.campaign.advertiserType, "BUSINESS");
  assert.equal(prismaClient.audits[0].metadata.advertiserType, "BUSINESS");
});

test("campaign submission rejects an invalid advertiser type", async () => {
  const prismaClient = makePrismaClient();

  await assert.rejects(
    createCommercialCampaign({
      ...tenant,
      advertiserName: "Example Advertiser",
      name: "Invalid advertiser type campaign",
      creativeAssetId: "asset-1",
      advertiserType: "UNRECOGNISED_TYPE",
      advertisingPurpose: "Promote a service.",
      startsAt: "2026-12-01T09:00:00.000Z",
      endsAt: "2026-12-31T17:00:00.000Z",
      prismaClient,
      assetInspector: async () => [{ id: "asset-1" }],
    }),
    /valid advertiser type/
  );

  assert.equal(prismaClient.state.campaign, null);
  assert.equal(prismaClient.audits.length, 0);
});
test("campaign submission rejects an ineligible creative before creating a campaign", async () => {
  const prismaClient = makePrismaClient();

  await assert.rejects(
    createCommercialCampaign({
      ...tenant,
      advertiserName: "Example Advertiser",
      name: "Invalid creative campaign",
      creativeAssetId: "asset-invalid",
      advertiserType: "BUSINESS",
      advertisingPurpose: "Promote a service.",
      startsAt: "2026-12-01T09:00:00.000Z",
      endsAt: "2026-12-31T17:00:00.000Z",
      prismaClient,
      assetInspector: async () => [],
    }),
    /not an eligible approved advertisement asset/
  );

  assert.equal(prismaClient.state.campaign, null);
  assert.equal(prismaClient.audits.length, 0);
});

test("policy review cannot access a campaign belonging to another tenant", async () => {
  const prismaClient = makePrismaClient(campaignFixture());

  await assert.rejects(
    reviewCommercialCampaignPolicy({
      ...tenant,
      organizationId: "another-org",
      decision: "APPROVED",
      reason: "Tenant isolation test.",
      prismaClient,
    }),
    { statusCode: 404 }
  );

  assert.equal(prismaClient.state.campaign.policyStatus, "PENDING");
  assert.equal(prismaClient.audits.length, 0);
});
