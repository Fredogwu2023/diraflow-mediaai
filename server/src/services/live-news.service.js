import { createHash } from "node:crypto";
import { prisma } from "../lib/prisma.js";
import { Prisma } from "../../generated/prisma/client.ts";
import { createAuditLog } from "./audit.service.js";
import { inspectApprovedCommercialAssets } from "./video.service.js";

export const LIVE_NEWS_TIMEZONE = "Africa/Lagos";
export const LIVE_NEWS_EDITION_HOURS = [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22];

function errorWithStatus(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function decodeXml(value) {
  return String(value || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tagValue(item, tag) {
  const match = item.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return match ? decodeXml(match[1]) : "";
}

export function parseRss(xml) {
  return [...String(xml).matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)]
    .map((match) => match[1])
    .map((item) => {
      const title = tagValue(item, "title");
      const link = tagValue(item, "link");
      const pubDateText = tagValue(item, "pubDate");
      const guid = tagValue(item, "guid");
      const description = tagValue(item, "description");
      const pubDate = pubDateText ? new Date(pubDateText) : null;
      return {
        title,
        link: link || guid,
        description,
        originalPublishedAt: pubDate && !Number.isNaN(pubDate.valueOf()) ? pubDate : null,
      };
    })
    .filter((item) => item.title && item.link);
}

export function normalizedDedupeKey(title) {
  return createHash("sha256")
    .update(String(title).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim())
    .digest("hex");
}

async function recordAgentAction({ organizationId, workspaceId, agentName, action, resourceType, resourceId, metadata, prismaClient = prisma }) {
  await prismaClient.newsAgentAction.create({
    data: { organizationId, workspaceId, agentName, action, resourceType, resourceId, metadata: metadata || null },
  }).catch((error) => console.error("Live News agent audit write failed:", error));
}

export async function listNewsSources({ organizationId, workspaceId }) {
  return prisma.newsSource.findMany({
    where: { organizationId, workspaceId },
    orderBy: [{ isActive: "desc" }, { name: "asc" }],
  });
}

export async function addNewsSource({ organizationId, workspaceId, name, sourceUrl, feedUrl, sourceType }) {
  const cleanName = String(name || "").trim();
  const cleanSourceUrl = String(sourceUrl || "").trim();
  const cleanFeedUrl = String(feedUrl || "").trim() || null;
  if (!cleanName || !cleanSourceUrl) {
    throw errorWithStatus("Source name and source URL are required.");
  }
  for (const url of [cleanSourceUrl, cleanFeedUrl].filter(Boolean)) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      throw errorWithStatus("Source URLs must be valid absolute URLs.");
    }
    if (!["http:", "https:"].includes(parsed.protocol)) {
      throw errorWithStatus("Only HTTP(S) news sources are permitted.");
    }
  }
  const source = await prisma.newsSource.create({
    data: {
      organizationId,
      workspaceId,
      name: cleanName,
      sourceUrl: cleanSourceUrl,
      feedUrl: cleanFeedUrl,
      sourceType: ["INTERNATIONAL", "NATIONAL", "AFRICAN", "REGIONAL", "OFFICIAL"].includes(sourceType)
        ? sourceType
        : "INTERNATIONAL",
    },
  });
  await recordAgentAction({
    organizationId,
    workspaceId,
    agentName: "Ifeoma",
    action: "SOURCE_ADDED",
    resourceType: "NewsSource",
    resourceId: source.id,
    metadata: { name: cleanName, sourceUrl: cleanSourceUrl, feedUrl: cleanFeedUrl },
  });
  return source;
}

export async function ingestNewsSource({ organizationId, workspaceId, sourceId }) {
  const source = await prisma.newsSource.findFirst({
    where: { id: sourceId, organizationId, workspaceId, isActive: true },
  });
  if (!source) throw errorWithStatus("Active news source was not found.", 404);
  if (!source.feedUrl) throw errorWithStatus("This source has no authorised RSS feed configured.", 409);

  const response = await fetch(source.feedUrl, {
    headers: { Accept: "application/rss+xml, application/xml, text/xml, application/atom+xml" },
  });
  if (!response.ok) {
    throw errorWithStatus(`News feed returned HTTP ${response.status}.`, 502);
  }
  const items = parseRss(await response.text());
  let ingested = 0;
  let deduplicated = 0;

  for (const item of items.slice(0, 100)) {
    const dedupeKey = normalizedDedupeKey(item.title);
    try {
      await prisma.newsStory.create({
        data: {
          organizationId,
          workspaceId,
          sourceId: source.id,
          title: item.title,
          summary: item.description || null,
          sourceUrl: item.link,
          status: "DISCOVERED",
          dedupeKey,
          originalPublishedAt: item.originalPublishedAt,
        },
      });
      ingested += 1;
    } catch (error) {
      if (error?.code === "P2002") deduplicated += 1;
      else throw error;
    }
  }
  await recordAgentAction({
    organizationId,
    workspaceId,
    agentName: "Ifeoma",
    action: "SOURCE_INGESTED",
    resourceType: "NewsSource",
    resourceId: source.id,
    metadata: { ingested, deduplicated, feedUrl: source.feedUrl },
  });
  return { sourceId: source.id, ingested, deduplicated, feedItems: items.length };
}

export async function updateNewsSource({ organizationId, workspaceId, sourceId, pollingEnabled, pollIntervalSeconds }) {
  const source = await prisma.newsSource.findFirst({
    where: { id: sourceId, organizationId, workspaceId },
  });
  if (!source) throw errorWithStatus("News source was not found.", 404);
  const interval = pollIntervalSeconds == null
    ? source.pollIntervalSeconds
    : Number(pollIntervalSeconds);
  if (!Number.isInteger(interval) || interval < 60 || interval > 86400) {
    throw errorWithStatus("Polling interval must be between 60 and 86400 seconds.");
  }
  const updated = await prisma.newsSource.update({
    where: { id: source.id },
    data: {
      pollingEnabled: pollingEnabled == null ? source.pollingEnabled : pollingEnabled === true,
      pollIntervalSeconds: interval,
      nextPollAt: pollingEnabled === false ? null : new Date(),
    },
  });
  await recordAgentAction({
    organizationId,
    workspaceId,
    agentName: "Ifeoma",
    action: pollingEnabled === false ? "SOURCE_DISABLED" : "SOURCE_CONFIGURED",
    resourceType: "NewsSource",
    resourceId: source.id,
    metadata: { pollingEnabled: updated.pollingEnabled, pollIntervalSeconds: interval },
  });
  return updated;
}

export async function prepareJunadosBulletin({ organizationId, workspaceId, editionId, prismaClient = prisma }) {
  const result = await prismaClient.$transaction(async (tx) => {
    const edition = await tx.newsEdition.findFirst({
      where: { id: editionId, organizationId, workspaceId },
    });

    if (!edition) throw errorWithStatus("News edition was not found.", 404);

    if (edition.approvalStatus !== "PENDING") {
      throw errorWithStatus("An approved or rejected edition cannot be re-prepared.", 409);
    }

    if (edition.storySnapshot && edition.storySnapshotSha256 && edition.bulletinScript) {
      return {
        held: false,
        alreadyPrepared: true,
        script: edition.bulletinScript,
        storyCount: Array.isArray(edition.storySnapshot) ? edition.storySnapshot.length : 0,
        storySnapshotSha256: edition.storySnapshotSha256,
      };
    }

    const stories = await tx.newsStory.findMany({
      where: { organizationId, workspaceId, status: "APPROVED" },
      include: { source: true },
      orderBy: [
        { isBreaking: "desc" },
        { importance: "desc" },
        { ingestedAt: "desc" },
        { id: "asc" },
      ],
      take: 10,
    });

    if (!stories.length) {
      return { held: true, reason: "NO VERIFIED NEWS", script: null };
    }

    const storySnapshot = stories.map((story) => ({
      id: story.id,
      title: story.title,
      summary: story.summary,
      sourceUrl: story.sourceUrl,
      subject: story.subject,
      geography: story.geography,
      importance: story.importance,
      isBreaking: story.isBreaking,
      originalPublishedAt: story.originalPublishedAt?.toISOString() ?? null,
      updatedAtSource: story.updatedAtSource?.toISOString() ?? null,
      ingestedAt: story.ingestedAt.toISOString(),
      verificationEvidence: story.verificationEvidence,
      confidence: story.confidence,
      approvedAt: story.approvedAt?.toISOString() ?? null,
      approvedById: story.approvedById,
      source: {
        id: story.source.id,
        name: story.source.name,
        sourceUrl: story.source.sourceUrl,
        sourceType: story.source.sourceType,
      },
    }));

    const lines = storySnapshot.map((story, index) => {
      const detail = String(story.summary || story.title).replace(/\s+/g, " ").trim();
      return `${index + 1}. ${detail} Source: ${story.source.name}.`;
    });

    const script = [
      "Live News bulletin.",
      ...lines,
      "These reports are based on the attributed source material listed above.",
    ].join("\n");

    const storySnapshotSha256 = createHash("sha256")
      .update(JSON.stringify(storySnapshot))
      .digest("hex");

    const saved = await tx.newsEdition.updateMany({
      where: {
        id: edition.id,
        organizationId,
        workspaceId,
        approvalStatus: "PENDING",
        storySnapshot: { equals: Prisma.DbNull },
        bulletinScript: null,
      },
      data: {
        storySnapshot,
        storySnapshotSha256,
        bulletinScript: script,
      },
    });

    if (saved.count !== 1) {
      const current = await tx.newsEdition.findFirst({
        where: { id: edition.id, organizationId, workspaceId },
      });

      if (
        current?.approvalStatus === "PENDING" &&
        current?.storySnapshot &&
        current?.storySnapshotSha256 &&
        current?.bulletinScript
      ) {
        return {
          held: false,
          alreadyPrepared: true,
          script: current.bulletinScript,
          storyCount: Array.isArray(current.storySnapshot) ? current.storySnapshot.length : 0,
          storySnapshotSha256: current.storySnapshotSha256,
        };
      }

      throw errorWithStatus("The bulletin changed while it was being prepared. Refresh and retry.", 409);
    }

    return {
      held: false,
      alreadyPrepared: false,
      script,
      storyCount: storySnapshot.length,
      sourceCount: new Set(storySnapshot.map((story) => story.source.id)).size,
      storySnapshotSha256,
    };
  });

  if (result.held) {
    await recordAgentAction({
      organizationId,
      workspaceId,
      agentName: "Junados",
      action: "BULLETIN_HELD",
      resourceType: "NewsEdition",
      resourceId: editionId,
      prismaClient,
      metadata: { reason: result.reason },
    });
    return result;
  }

  if (!result.alreadyPrepared) {
    await recordAgentAction({
      organizationId,
      workspaceId,
      agentName: "Junados",
      action: "BULLETIN_SCRIPT_PREPARED",
      resourceType: "NewsEdition",
      resourceId: editionId,
      prismaClient,
      metadata: {
        approvedStoryCount: result.storyCount,
        sourceCount: result.sourceCount,
        storySnapshotSha256: result.storySnapshotSha256,
      },
    });
  }

  return result;
}
export async function decideNewsEditionApproval({
  organizationId,
  workspaceId,
  editionId,
  userId,
  decision,
  note,
  ipAddress = null,
  userAgent = null,
  prismaClient = prisma,
}) {
  if (!organizationId || !workspaceId || !editionId || !userId) {
    throw errorWithStatus("Authenticated organisation, workspace, edition and user context are required.", 403);
  }

  if (!["APPROVED", "REJECTED"].includes(decision)) {
    throw errorWithStatus("Edition decision must be APPROVED or REJECTED.");
  }

  const cleanNote = String(note || "").trim();

  if (decision === "REJECTED" && !cleanNote) {
    throw errorWithStatus("A reason is required when rejecting an edition for correction.");
  }

  return prismaClient.$transaction(async (tx) => {
    const edition = await tx.newsEdition.findFirst({
      where: { id: editionId, organizationId, workspaceId },
    });

    if (!edition) {
      throw errorWithStatus("News edition was not found.", 404);
    }

    if (edition.approvalStatus !== "PENDING") {
      throw errorWithStatus("This edition already has an approval decision.", 409);
    }

    if (decision === "APPROVED") {
      if (!edition.storySnapshot || !edition.storySnapshotSha256 || !edition.bulletinScript) {
        throw errorWithStatus("Junados must prepare the bulletin before an edition can be approved.", 409);
      }

      const actualHash = createHash("sha256")
        .update(JSON.stringify(edition.storySnapshot))
        .digest("hex");

      if (actualHash !== edition.storySnapshotSha256) {
        throw errorWithStatus("The bulletin story snapshot failed its integrity check. Refresh and investigate the edition.", 409);
      }
    }

    const decidedAt = new Date();
    const approved = decision === "APPROVED";

    const updated = await tx.newsEdition.updateMany({
      where: {
        id: editionId,
        organizationId,
        workspaceId,
        approvalStatus: "PENDING",
      },
      data: {
        approvalStatus: decision,
        approvedById: approved ? userId : null,
        approvedAt: approved ? decidedAt : null,
        rejectedById: approved ? null : userId,
        rejectedAt: approved ? null : decidedAt,
        approvalNote: cleanNote || null,
      },
    });

    if (updated.count !== 1) {
      throw errorWithStatus("The edition decision was already recorded. Refresh and review its current status.", 409);
    }

    await createAuditLog({
      organizationId,
      workspaceId,
      userId,
      action: approved ? "NEWS_EDITION_APPROVED" : "NEWS_EDITION_REJECTED",
      resource: "NewsEdition",
      resourceId: editionId,
      metadata: {
        decision,
        approvalNote: cleanNote || null,
        storySnapshotSha256: edition.storySnapshotSha256,
        storyCount: Array.isArray(edition.storySnapshot) ? edition.storySnapshot.length : 0,
      },
      ipAddress,
      userAgent,
      prismaClient: tx,
    });

    return tx.newsEdition.findFirst({
      where: { id: editionId, organizationId, workspaceId },
    });
  });
}
export async function placeEligibleLiveNewsCommercial({
  organizationId,
  workspaceId,
  editionId,
  prismaClient = prisma,
  assetInspector = inspectApprovedCommercialAssets,
}) {
  const now = new Date();
  const existingPlacement = await prismaClient.commercialPlacement.findFirst({
    where: { organizationId, workspaceId, editionId, position: 1 },
    select: {
      id: true,
      campaignId: true,
      scheduledDurationSeconds: true,
    },
  });

  const campaign = await prismaClient.commercialCampaign.findFirst({
    where: {
      organizationId,
      workspaceId,
      ...(existingPlacement ? { id: existingPlacement.campaignId } : {}),
      status: "APPROVED",
      policyStatus: "APPROVED",
      startsAt: { lte: now },
      endsAt: { gte: now },
    },
    orderBy: { startsAt: "desc" },
  });

  if (!campaign) {
    return {
      placed: false,
      reason: existingPlacement
        ? "EXISTING_COMMERCIAL_PLACEMENT_NOT_ELIGIBLE"
        : "NO_ELIGIBLE_APPROVED_COMMERCIAL",
      commercialAssetIds: [],
      commercialDurationSeconds: 0,
    };
  }

  const creative = await prismaClient.mediaAsset.findFirst({
    where: {
      id: campaign.creativeAssetId,
      organizationId,
      workspaceId,
      status: "AVAILABLE",
      isAdvertisement: true,
      mimeType: { startsWith: "video/" },
      content: {
        is: {
          organizationId,
          workspaceId,
          status: "APPROVED",
        },
      },
    },
    select: { id: true },
  });

  if (!creative) {
    return {
      placed: false,
      reason: existingPlacement
        ? "EXISTING_COMMERCIAL_CREATIVE_NOT_ELIGIBLE"
        : "COMMERCIAL_CREATIVE_NOT_ELIGIBLE",
      commercialAssetIds: [],
      commercialDurationSeconds: 0,
    };
  }

  const inspected = await assetInspector({
    assetIds: [creative.id],
    organizationId,
    workspaceId,
    fps: 30,
    prismaClient,
  });

  const verifiedAsset = inspected[0];

  if (
    !verifiedAsset ||
    !Number.isFinite(verifiedAsset.durationSeconds) ||
    verifiedAsset.durationSeconds <= 0 ||
    verifiedAsset.durationSeconds > 180
  ) {
    return {
      placed: false,
      reason: "COMMERCIAL_EXCEEDS_180_SECOND_LIMIT",
      commercialAssetIds: [],
      commercialDurationSeconds: 0,
    };
  }

  if (existingPlacement) {
    const savedDuration = Number(existingPlacement.scheduledDurationSeconds);
    if (
      !Number.isFinite(savedDuration) ||
      savedDuration <= 0 ||
      savedDuration > 180 ||
      Math.abs(verifiedAsset.durationSeconds - savedDuration) > 0.05
    ) {
      return {
        placed: false,
        reason: "EXISTING_COMMERCIAL_DURATION_CHANGED",
        commercialAssetIds: [],
        commercialDurationSeconds: 0,
      };
    }

    return {
      placed: true,
      reused: true,
      campaignId: campaign.id,
      advertiserName: campaign.advertiserName,
      commercialAssetIds: [creative.id],
      commercialDurationSeconds: savedDuration,
      verifiedAsset,
    };
  }

  await prismaClient.commercialPlacement.upsert({
    where: {
      editionId_campaignId_position: {
        editionId,
        campaignId: campaign.id,
        position: 1,
      },
    },
    create: {
      organizationId,
      workspaceId,
      campaignId: campaign.id,
      editionId,
      position: 1,
      scheduledDurationSeconds: verifiedAsset.durationSeconds,
    },
    update: {
      scheduledDurationSeconds: verifiedAsset.durationSeconds,
    },
  });

  await recordAgentAction({
    organizationId,
    workspaceId,
    agentName: "Danjuma",
    action: "COMMERCIAL_PLACEMENT_CREATED",
    resourceType: "NewsEdition",
    resourceId: editionId,
    metadata: {
      campaignId: campaign.id,
      advertiserName: campaign.advertiserName,
      creativeAssetId: creative.id,
      verifiedDurationSeconds: verifiedAsset.durationSeconds,
      assetSha256: verifiedAsset.assetSha256,
    },
    prismaClient,
  });

  return {
    placed: true,
    campaignId: campaign.id,
    advertiserName: campaign.advertiserName,
    commercialAssetIds: [creative.id],
    commercialDurationSeconds: verifiedAsset.durationSeconds,
    verifiedAsset,
  };
}

export async function listNewsStories({ organizationId, workspaceId, status, search }) {
  const normalizedSearch = String(search || "").trim();
  return prisma.newsStory.findMany({
    where: {
      organizationId,
      workspaceId,
      ...(status ? { status } : {}),
      ...(normalizedSearch
        ? {
            OR: [
              { title: { contains: normalizedSearch, mode: "insensitive" } },
              { summary: { contains: normalizedSearch, mode: "insensitive" } },
              { geography: { contains: normalizedSearch, mode: "insensitive" } },
              { subject: { contains: normalizedSearch, mode: "insensitive" } },
            ],
          }
        : {}),
    },
    include: { source: true, verificationAudit: { orderBy: { createdAt: "desc" }, take: 10 } },
    orderBy: [{ isBreaking: "desc" }, { importance: "desc" }, { ingestedAt: "desc" }],
  });
}

export async function transitionNewsStory({ organizationId, workspaceId, storyId, userId, status, evidence, confidence, note }) {
  const allowed = ["DISCOVERED", "VERIFYING", "VERIFIED", "NEEDS_REVIEW", "REJECTED", "APPROVED", "HELD"];
  if (!allowed.includes(status)) throw errorWithStatus("Invalid editorial status.");
  const story = await prisma.newsStory.findFirst({ where: { id: storyId, organizationId, workspaceId } });
  if (!story) throw errorWithStatus("Story was not found.", 404);

  const transitions = {
    DISCOVERED: ["NEEDS_REVIEW"],
    REJECTED: ["NEEDS_REVIEW"],
    NEEDS_REVIEW: ["VERIFYING", "REJECTED"],
    VERIFYING: ["VERIFIED", "REJECTED"],
    VERIFIED: ["APPROVED"],
  };

  if (!transitions[story.status]?.includes(status)) {
    throw errorWithStatus(`Invalid story transition: ${story.status} to ${status}.`, 409);
  }

  const decisionNote = String(note || "").trim();
  if (status === "REJECTED" && !decisionNote) {
    throw errorWithStatus("A reason is required when returning a story for correction.");
  }

  const numericConfidence = confidence == null ? null : Number(confidence);
  if (numericConfidence != null && (!Number.isInteger(numericConfidence) || numericConfidence < 0 || numericConfidence > 100)) {
    throw errorWithStatus("Confidence must be an integer from 0 to 100.");
  }
  const updated = await prisma.$transaction(async (tx) => {
    const result = await tx.newsStory.update({
      where: { id: story.id },
      data: {
        status,
        confidence: numericConfidence,
        verificationEvidence: evidence || null,
        approvedAt: status === "APPROVED" ? new Date() : null,
        approvedById: status === "APPROVED" ? userId : story.approvedById,
      },
    });
    await tx.newsVerificationAudit.create({
      data: {
        organizationId,
        workspaceId,
        storyId: story.id,
        actorId: userId,
        fromStatus: story.status,
        toStatus: status,
        evidence: evidence || null,
        confidence: numericConfidence,
        note: decisionNote || null,
      },
    });
    return result;
  });
  await recordAgentAction({
    organizationId,
    workspaceId,
    agentName: status === "APPROVED" ? "Junados" : "Titilayo",
    action: `STORY_${status}`,
    resourceType: "NewsStory",
    resourceId: story.id,
    metadata: { fromStatus: story.status, confidence: numericConfidence, note: String(note || "").trim() || null },
  });
  await createAuditLog({
    organizationId,
    workspaceId,
    userId,
    action: "NEWS_STORY_STATUS_CHANGED",
    resource: "NewsStory",
    resourceId: story.id,
    metadata: { fromStatus: story.status, toStatus: status, confidence: numericConfidence },
  });
  return updated;
}

export async function renewNewsEditionLease({
  editionId,
  workerId,
  leaseSeconds,
  prismaClient = prisma,
}) {
  if (!editionId || !workerId || !Number.isInteger(leaseSeconds) || leaseSeconds < 60) {
    throw errorWithStatus("Edition, worker and valid lease duration are required.");
  }
  const now = new Date();
  const renewed = await prismaClient.newsEdition.updateMany({
    where: {
      id: editionId,
      status: "PROCESSING",
      leaseOwner: workerId,
      leaseExpiresAt: { gt: now },
    },
    data: {
      heartbeatAt: now,
      leaseExpiresAt: new Date(now.valueOf() + leaseSeconds * 1000),
    },
  });
  return renewed.count === 1;
}

export async function ensureNewsEditionSchedule({ organizationId, workspaceId }) {
  const today = lagosDateParts(new Date());
  for (let dayOffset = 0; dayOffset <= 2; dayOffset += 1) {
    const day = new Date(Date.UTC(today.year, today.month - 1, today.day + dayOffset));
    for (const [index, hour] of LIVE_NEWS_EDITION_HOURS.entries()) {
      const scheduledAt = lagosLocalHourToInstant({
        year: day.getUTCFullYear(),
        month: day.getUTCMonth() + 1,
        day: day.getUTCDate(),
        hour,
      });
      const dateKey = `${day.getUTCFullYear()}-${String(day.getUTCMonth() + 1).padStart(2, "0")}-${String(day.getUTCDate()).padStart(2, "0")}`;
      const identity = `${dateKey}-T${String(hour).padStart(2, "0")}00`;
      await prisma.newsEdition.upsert({
        where: {
          organizationId_workspaceId_scheduledIdentity: {
            organizationId,
            workspaceId,
            scheduledIdentity: identity,
          },
        },
        create: {
          organizationId,
          workspaceId,
          editionNumber: index + 1,
          scheduledIdentity: identity,
          scheduledAt,
          timezone: LIVE_NEWS_TIMEZONE,
        },
        update: {},
      });
    }
  }
}

export function lagosDateParts(date) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: LIVE_NEWS_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = Object.fromEntries(formatter.formatToParts(date).filter((part) => part.type !== "literal").map((part) => [part.type, Number(part.value)]));
  return { year: parts.year, month: parts.month, day: parts.day };
}

export function lagosLocalHourToInstant({ year, month, day, hour }) {
  return new Date(Date.UTC(year, month - 1, day, hour - 1, 0, 0));
}

export async function listNewsWorkspace({ organizationId, workspaceId }) {
  await ensureNewsEditionSchedule({ organizationId, workspaceId });
  await ensureNewsroomAgents({ organizationId, workspaceId });

  const now = new Date();
  const today = lagosDateParts(now);
  const tomorrow = new Date(Date.UTC(today.year, today.month - 1, today.day + 1));
  const dayStart = lagosLocalHourToInstant({ ...today, hour: 0 });
  const dayEnd = lagosLocalHourToInstant({
    year: tomorrow.getUTCFullYear(),
    month: tomorrow.getUTCMonth() + 1,
    day: tomorrow.getUTCDate(),
    hour: 0,
  });

  const [sources, stories, editions, nextEdition] = await Promise.all([
    listNewsSources({ organizationId, workspaceId }),
    listNewsStories({ organizationId, workspaceId }),
    prisma.newsEdition.findMany({
      where: {
        organizationId,
        workspaceId,
        scheduledAt: { gte: dayStart, lt: dayEnd },
      },
      orderBy: { scheduledAt: "asc" },
      take: 12,
      include: {
        approvedBy: { select: { id: true, email: true } },
        rejectedBy: { select: { id: true, email: true } },
        content: {
          select: { id: true, title: true, status: true, createdAt: true },
        },
        videoProject: {
          select: { id: true, title: true, status: true, createdAt: true },
        },
        videoRenderJob: {
          select: {
            id: true,
            status: true,
            programmeDurationSeconds: true,
            commercialDurationSeconds: true,
            finalDurationSeconds: true,
            totalSegments: true,
            completedSegments: true,
            attemptCount: true,
            maxAttempts: true,
            errorCode: true,
            errorMessage: true,
            startedAt: true,
            completedAt: true,
            updatedAt: true,
            outputMediaAsset: {
              select: {
                id: true,
                originalFilename: true,
                mimeType: true,
                status: true,
                createdAt: true,
              },
            },
          },
        },
        bulletinMediaAsset: {
          select: {
            id: true,
            originalFilename: true,
            mimeType: true,
            status: true,
            createdAt: true,
          },
        },
      },
    }),
    prisma.newsEdition.findFirst({
      where: {
        organizationId,
        workspaceId,
        status: "SCHEDULED",
        scheduledAt: { gte: now },
      },
      orderBy: { scheduledAt: "asc" },
      select: {
        id: true,
        editionNumber: true,
        scheduledAt: true,
        status: true,
      },
    }),
  ]);

  return {
    sources,
    stories,
    editions,
    nextEdition,
    timezone: LIVE_NEWS_TIMEZONE,
    editionHours: LIVE_NEWS_EDITION_HOURS,
  };
}

export async function ensureNewsroomAgents({ organizationId, workspaceId }) {
  const agents = [
    ["Morris", "DISPATCHER"],
    ["Ifeoma", "NEWS_INTELLIGENCE"],
    ["Titilayo", "NEWS_VERIFICATION"],
    ["Junados", "EDITORIAL_BULLETIN"],
    ["Danjuma", "COMMERCIAL_ADVERTISING"],
    ["Nombini", "PUBLISHING_AUDIENCE"],
  ];
  for (const [name, role] of agents) {
    await prisma.newsroomAgent.upsert({
      where: {
        organizationId_workspaceId_name: {
          organizationId,
          workspaceId,
          name,
        },
      },
      create: { organizationId, workspaceId, name, role },
      update: { role, isActive: true },
    });
  }
}
export async function completeLinkedNewsEdition({
  job,
  asset,
  finalVideo,
  prismaClient = prisma,
}) {
  return prismaClient.newsEdition.updateMany({
    where: {
      videoRenderJobId: job.id,
      status: "QUEUED",
    },
    data: {
      status: "COMPLETED",
      completedAt: new Date(),
      actualNewsDurationSeconds: job.programmeDurationSeconds,
      actualCommercialDurationSeconds: job.commercialDurationSeconds,
      finalRenderedDurationSeconds: finalVideo.metadata.durationInSeconds,
      bulletinMediaAssetId: asset.id,
      errorCode: null,
      errorMessage: null,
    },
  });
}