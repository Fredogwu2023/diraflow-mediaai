import { prisma } from "../lib/prisma.js";
import { createAuditLog } from "./audit.service.js";
import { inspectApprovedCommercialAssets } from "./video.service.js";

const ADVERTISER_TYPES = [
  "BUSINESS",
  "ACADEMIC",
  "INSTITUTION",
  "ORGANISATION",
  "BLOGGER",
  "MEDIA_CONTENT_CREATOR",
];

function campaignError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function requiredText(value, field) {
  if (typeof value !== "string" || !value.trim()) {
    throw campaignError(`${field} is required.`);
  }
  return value.trim();
}

function validDate(value, field) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) {
    throw campaignError(`${field} must be a valid date.`);
  }
  return date;
}

async function writeCampaignAudit(tx, details) {
  return createAuditLog({
    ...details,
    prismaClient: tx,
  });
}

export async function listCommercialCampaigns({
  organizationId,
  workspaceId,
  prismaClient = prisma,
}) {
  const campaigns = await prismaClient.commercialCampaign.findMany({
    where: { organizationId, workspaceId },
    orderBy: { createdAt: "desc" },
  });

  const assetIds = [...new Set(campaigns.map((item) => item.creativeAssetId))];

  const assets = assetIds.length
    ? await prismaClient.mediaAsset.findMany({
        where: {
          id: { in: assetIds },
          organizationId,
          workspaceId,
        },
        select: {
          id: true,
          originalFilename: true,
          mimeType: true,
          status: true,
          isAdvertisement: true,
        },
      })
    : [];

  const assetsById = new Map(assets.map((asset) => [asset.id, asset]));

  return campaigns.map((campaign) => ({
    ...campaign,
    creativeAsset: assetsById.get(campaign.creativeAssetId) || null,
  }));
}

export async function createCommercialCampaign({
  organizationId,
  workspaceId,
  userId,
  advertiserName,
  name,
  creativeAssetId,
  advertiserType,
  advertisingPurpose,
  advertDescription,
  startsAt,
  endsAt,
  ipAddress,
  userAgent,
  prismaClient = prisma,
  assetInspector = inspectApprovedCommercialAssets,
}) {
  const cleanAdvertiser = requiredText(advertiserName, "Advertiser name");
  const cleanName = requiredText(name, "Campaign name");
  const cleanAssetId = requiredText(creativeAssetId, "Creative asset");
  const cleanPurpose = requiredText(advertisingPurpose, "Advertising purpose");

  if (!ADVERTISER_TYPES.includes(advertiserType)) {
    throw campaignError("Select a valid advertiser type.");
  }

  const start = validDate(startsAt, "Campaign start date");
  const end = validDate(endsAt, "Campaign end date");

  if (end <= start) {
    throw campaignError("Campaign end date must be after its start date.");
  }

  const inspectedAssets = await assetInspector({
    assetIds: [cleanAssetId],
    organizationId,
    workspaceId,
    prismaClient,
  });

  if (
    inspectedAssets.length !== 1 ||
    inspectedAssets[0].id !== cleanAssetId
  ) {
    throw campaignError(
      "The selected creative is not an eligible approved advertisement asset."
    );
  }

  return prismaClient.$transaction(async (tx) => {
    const campaign = await tx.commercialCampaign.create({
      data: {
        organizationId,
        workspaceId,
        advertiserName: cleanAdvertiser,
        name: cleanName,
        creativeAssetId: cleanAssetId,
        advertiserType,
        advertisingPurpose: cleanPurpose,
        advertDescription:
          typeof advertDescription === "string"
            ? advertDescription.trim() || null
            : null,
        startsAt: start,
        endsAt: end,
        status: "PENDING",
        policyStatus: "PENDING",
      },
    });

    await writeCampaignAudit(tx, {
      organizationId,
      workspaceId,
      userId,
      action: "COMMERCIAL_CAMPAIGN_SUBMITTED",
      resource: "CommercialCampaign",
      resourceId: campaign.id,
      metadata: {
        advertiserType,
        advertisingPurpose: cleanPurpose,
        creativeAssetId: cleanAssetId,
      },
      ipAddress,
      userAgent,
    });

    return campaign;
  });
}

export async function reviewCommercialCampaignPolicy({
  organizationId,
  workspaceId,
  campaignId,
  userId,
  decision,
  reason,
  ipAddress,
  userAgent,
  prismaClient = prisma,
}) {
  if (!["APPROVED", "BLOCKED"].includes(decision)) {
    throw campaignError("Policy decision must be APPROVED or BLOCKED.");
  }

  const reviewerReason = requiredText(reason, "Policy review reason");

  return prismaClient.$transaction(async (tx) => {
    const campaign = await tx.commercialCampaign.findFirst({
      where: { id: campaignId, organizationId, workspaceId },
    });

    if (!campaign) {
      throw campaignError("Commercial campaign was not found.", 404);
    }

    if (campaign.policyStatus !== "PENDING") {
      throw campaignError("This campaign has already received a policy decision.", 409);
    }

    const updated = await tx.commercialCampaign.updateMany({
      where: {
        id: campaignId,
        organizationId,
        workspaceId,
        policyStatus: "PENDING",
      },
      data: {
        policyStatus: decision,
        policyReason: reviewerReason,
        policyReviewedAt: new Date(),
        policyReviewedById: userId,
      },
    });

    if (updated.count !== 1) {
      throw campaignError("The campaign policy decision changed concurrently. Reload and review again.", 409);
    }

    const result = await tx.commercialCampaign.findFirst({
      where: { id: campaignId, organizationId, workspaceId },
    });

    await writeCampaignAudit(tx, {
      organizationId,
      workspaceId,
      userId,
      action:
        decision === "APPROVED"
          ? "COMMERCIAL_POLICY_APPROVED"
          : "COMMERCIAL_POLICY_BLOCKED",
      resource: "CommercialCampaign",
      resourceId: campaignId,
      metadata: {
        requestedDecision: decision,
        actualDecision: decision,
        advertiserType: campaign.advertiserType,
        advertisingCategory: campaign.advertisingCategory,
        reason: reviewerReason,
      },
      ipAddress,
      userAgent,
    });

    return result;
  });
}

export async function approveCommercialCampaign({
  organizationId,
  workspaceId,
  campaignId,
  userId,
  ipAddress,
  userAgent,
  prismaClient = prisma,
}) {
  return prismaClient.$transaction(async (tx) => {
    const campaign = await tx.commercialCampaign.findFirst({
      where: { id: campaignId, organizationId, workspaceId },
    });

    if (!campaign) {
      throw campaignError("Commercial campaign was not found.", 404);
    }

    if (campaign.policyStatus !== "APPROVED") {
      throw campaignError("Policy approval is required before final approval.", 409);
    }

    if (campaign.status !== "PENDING") {
      throw campaignError("This campaign is not awaiting final approval.", 409);
    }

    const updated = await tx.commercialCampaign.updateMany({
      where: {
        id: campaignId,
        organizationId,
        workspaceId,
        policyStatus: "APPROVED",
        status: "PENDING",
      },
      data: {
        status: "APPROVED",
        approvedAt: new Date(),
        approvedById: userId,
      },
    });

    if (updated.count !== 1) {
      throw campaignError("The campaign approval state changed concurrently. Reload and try again.", 409);
    }

    const result = await tx.commercialCampaign.findFirst({
      where: { id: campaignId, organizationId, workspaceId },
    });

    await writeCampaignAudit(tx, {
      organizationId,
      workspaceId,
      userId,
      action: "COMMERCIAL_CAMPAIGN_APPROVED",
      resource: "CommercialCampaign",
      resourceId: campaignId,
      metadata: {
        policyStatus: campaign.policyStatus,
      },
      ipAddress,
      userAgent,
    });

    return result;
  });
}

export async function rejectCommercialCampaign({
  organizationId,
  workspaceId,
  campaignId,
  userId,
  reason,
  ipAddress,
  userAgent,
  prismaClient = prisma,
}) {
  const rejectionReason = requiredText(reason, "Rejection reason");

  return prismaClient.$transaction(async (tx) => {
    const campaign = await tx.commercialCampaign.findFirst({
      where: { id: campaignId, organizationId, workspaceId },
    });

    if (!campaign) {
      throw campaignError("Commercial campaign was not found.", 404);
    }

    if (campaign.policyStatus !== "APPROVED") {
      throw campaignError("Policy approval is required before final rejection.", 409);
    }

    if (campaign.status !== "PENDING") {
      throw campaignError("This campaign is not awaiting a final decision.", 409);
    }

    const updated = await tx.commercialCampaign.updateMany({
      where: {
        id: campaignId,
        organizationId,
        workspaceId,
        policyStatus: "APPROVED",
        status: "PENDING",
      },
      data: { status: "REJECTED" },
    });

    if (updated.count !== 1) {
      throw campaignError("The campaign decision changed concurrently. Reload and try again.", 409);
    }

    const result = await tx.commercialCampaign.findFirst({
      where: { id: campaignId, organizationId, workspaceId },
    });

    await writeCampaignAudit(tx, {
      organizationId,
      workspaceId,
      userId,
      action: "COMMERCIAL_CAMPAIGN_REJECTED",
      resource: "CommercialCampaign",
      resourceId: campaignId,
      metadata: { reason: rejectionReason },
      ipAddress,
      userAgent,
    });

    return result;
  });
}

