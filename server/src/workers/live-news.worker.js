import "dotenv/config";
import { randomUUID } from "node:crypto";
import { resolveMacusHandoffDurations } from "./live-news-handoff.js";
import { prisma } from "../lib/prisma.js";
import {
  ensureNewsEditionSchedule,
  ensureNewsroomAgents,
  ingestNewsSource,
  prepareJunadosBulletin,
  placeEligibleLiveNewsCommercial,
  renewNewsEditionLease,
} from "../services/live-news.service.js";
import { submitContentToProduction } from "../services/video.service.js";

const WORKER_ID = `live-news-${randomUUID()}`;
const pollIntervalMs = Math.max(
  5000,
  Number.parseInt(process.env.LIVE_NEWS_POLL_INTERVAL_MS || "30000", 10) || 30000,
);
const leaseSeconds = Math.max(
  60,
  Number.parseInt(process.env.LIVE_NEWS_LEASE_SECONDS || "300", 10) || 300,
);

let stopping = false;
let cycleRunning = false;

function log(event, details = {}) {
  console.log(JSON.stringify({
    timestamp: new Date().toISOString(),
    component: "live-news-worker",
    workerId: WORKER_ID,
    event,
    ...details,
  }));
}

async function ensureSchedulesAndAgents() {
  const workspaces = await prisma.workspace.findMany({
    where: {
      isActive: true,
      organization: { isActive: true },
      ...(process.env.LIVE_NEWS_WORKSPACE_ID
        ? { id: process.env.LIVE_NEWS_WORKSPACE_ID }
        : {}),
      ...(process.env.LIVE_NEWS_ORGANIZATION_ID
        ? { organizationId: process.env.LIVE_NEWS_ORGANIZATION_ID }
        : {}),
    },
    select: { id: true, organizationId: true },
  });
  for (const workspace of workspaces) {
    await ensureNewsEditionSchedule({
      organizationId: workspace.organizationId,
      workspaceId: workspace.id,
    });
    await ensureNewsroomAgents({
      organizationId: workspace.organizationId,
      workspaceId: workspace.id,
    });
  }
  return workspaces.length;
}

async function pollSources() {
  const now = new Date();
  const sources = await prisma.newsSource.findMany({
    where: {
      isActive: true,
      pollingEnabled: true,
      feedUrl: { not: null },
      OR: [{ nextPollAt: null }, { nextPollAt: { lte: now } }],
      ...(process.env.LIVE_NEWS_WORKSPACE_ID
        ? { workspaceId: process.env.LIVE_NEWS_WORKSPACE_ID }
        : {}),
      ...(process.env.LIVE_NEWS_ORGANIZATION_ID
        ? { organizationId: process.env.LIVE_NEWS_ORGANIZATION_ID }
        : {}),
    },
    take: 50,
  });
  let ingested = 0;
  let failed = 0;
  for (const source of sources) {
    try {
      const result = await ingestNewsSource({
        organizationId: source.organizationId,
        workspaceId: source.workspaceId,
        sourceId: source.id,
      });
      ingested += result.ingested;
      await prisma.newsSource.update({
        where: { id: source.id },
        data: {
          lastPolledAt: now,
          nextPollAt: new Date(now.valueOf() + source.pollIntervalSeconds * 1000),
          lastPollError: null,
        },
      });
    } catch (error) {
      failed += 1;
      await prisma.newsSource.update({
        where: { id: source.id },
        data: {
          lastPolledAt: now,
          nextPollAt: new Date(now.valueOf() + source.pollIntervalSeconds * 1000),
          lastPollError: String(error?.message || error).slice(0, 2000),
        },
      }).catch(() => {});
      log("source_poll_failed", {
        sourceId: source.id,
        message: String(error?.message || error).slice(0, 2000),
      });
    }
  }
  return { sourcesChecked: sources.length, ingested, failed };
}

async function claimEdition(edition) {
  const expiresAt = new Date(Date.now() + leaseSeconds * 1000);
  const claimed = await prisma.newsEdition.updateMany({
    where: {
      id: edition.id,
      status: "SCHEDULED",
      scheduledAt: { lte: new Date(Date.now() + 20 * 60 * 1000) },
    },
    data: {
      status: "PROCESSING",
      actualStartAt: new Date(),
      attemptCount: { increment: 1 },
      leaseOwner: WORKER_ID,
      leaseExpiresAt: expiresAt,
      heartbeatAt: new Date(),
      errorCode: null,
      errorMessage: null,
    },
  });
  return claimed.count === 1;
}

async function recoverExpiredLeases() {
  const now = new Date();
  const expired = await prisma.newsEdition.findMany({
    where: {
      status: "PROCESSING",
      leaseExpiresAt: { lt: now },
    },
    take: 100,
  });

  let recovered = 0;

  for (const edition of expired) {
    const terminal = edition.attemptCount >= edition.maxAttempts;

    await prisma.newsEdition.update({
      where: { id: edition.id },
      data: {
        status: terminal
          ? "FAILED"
          : edition.approvalStatus === "APPROVED" && !edition.videoProjectId
            ? "QUEUED"
            : "SCHEDULED",
        leaseOwner: null,
        leaseExpiresAt: null,
        heartbeatAt: null,
        nextAttemptAt: terminal ? null : new Date(now.valueOf() + 60000),
        ...(terminal
          ? {
              errorCode: "LIVE_NEWS_RETRY_LIMIT",
              errorMessage: "Edition retry limit exhausted after an interrupted execution.",
            }
          : {
              errorCode: "LIVE_NEWS_LEASE_RECOVERED",
              errorMessage: "An interrupted worker execution was recovered for retry.",
            }),
      },
    });

    if (!terminal) recovered += 1;
  }

  return { expired: expired.length, recovered };
}

async function processEdition(edition) {
  let leaseLost = false;
  let heartbeatBusy = false;
  const heartbeat = setInterval(async () => {
    if (heartbeatBusy || leaseLost) return;
    heartbeatBusy = true;
    try {
      const renewed = await renewNewsEditionLease({
        editionId: edition.id,
        workerId: WORKER_ID,
        leaseSeconds,
        prismaClient: prisma,
      });
      if (!renewed) leaseLost = true;
    } catch {
      leaseLost = true;
    } finally {
      heartbeatBusy = false;
    }
  }, Math.max(10000, leaseSeconds * 250));
  heartbeat.unref?.();

  const assertLeaseOwned = () => {
    if (leaseLost) {
      const error = new Error('Live News edition lease was lost; this worker must stop.');
      error.code = 'NEWS_EDITION_LEASE_LOST';
      throw error;
    }
  };

  try {
    assertLeaseOwned();
    const result = await prepareJunadosBulletin({
      organizationId: edition.organizationId,
      workspaceId: edition.workspaceId,
      editionId: edition.id,
    });

    assertLeaseOwned();
    if (!result.held) {
      await prisma.newsEdition.updateMany({
        where: {
          id: edition.id,
          status: "PROCESSING",
          leaseOwner: WORKER_ID,
        },
        data: {
          status: "QUEUED",
          actualNewsDurationSeconds: null,
          actualCommercialDurationSeconds: null,
          finalRenderedDurationSeconds: null,
          leaseOwner: null,
          leaseExpiresAt: null,
          heartbeatAt: null,
          errorCode: "AWAITING_EDITORIAL_APPROVAL",
          errorMessage: "Junados script is prepared and awaiting authorised editorial approval.",
        },
      });

      log("edition_awaiting_editorial_approval", {
        editionId: edition.id,
        storyCount: result.storyCount,
      });
    } else {
      await prisma.newsEdition.updateMany({
        where: {
          id: edition.id,
          status: "PROCESSING",
          leaseOwner: WORKER_ID,
        },
        data: {
          status: "HELD",
          heldReason: "NO VERIFIED NEWS",
          leaseOwner: null,
          leaseExpiresAt: null,
          heartbeatAt: null,
        },
      });

      log("edition_held_no_verified_news", { editionId: edition.id });
    }
  } catch (error) {
    if (error?.code === "NEWS_EDITION_LEASE_LOST") {
      log("edition_lease_lost_worker_stopped", { editionId: edition.id });
      return;
    }
    const latestEdition = await prisma.newsEdition.findUnique({
      where: { id: edition.id },
      select: { attemptCount: true, maxAttempts: true },
    });

    const terminal = latestEdition &&
      latestEdition.attemptCount >= latestEdition.maxAttempts;

    await prisma.newsEdition.updateMany({
      where: {
        id: edition.id,
        status: "PROCESSING",
        leaseOwner: WORKER_ID,
      },
      data: {
        status: terminal ? "FAILED" : "SCHEDULED",
        heldReason: null,
        errorCode: "LIVE_NEWS_EXECUTION_FAILED",
        errorMessage: String(error?.message || error).slice(0, 2000),
        leaseOwner: null,
        leaseExpiresAt: null,
        heartbeatAt: null,
        nextAttemptAt: terminal ? null : new Date(Date.now() + 60000),
      },
    });

    log("edition_preparation_failed", {
      editionId: edition.id,
      message: String(error?.message || error).slice(0, 2000),
    });
  } finally {
    clearInterval(heartbeat);
  }
}

async function claimApprovedEdition(edition) {
  const now = new Date();

  const claimed = await prisma.newsEdition.updateMany({
    where: {
      id: edition.id,
      status: "QUEUED",
      approvalStatus: "APPROVED",
      videoProjectId: null,
      OR: [
        { nextAttemptAt: null },
        { nextAttemptAt: { lte: now } },
      ],
    },
    data: {
      status: "PROCESSING",
      attemptCount: { increment: 1 },
      leaseOwner: WORKER_ID,
      leaseExpiresAt: new Date(now.valueOf() + leaseSeconds * 1000),
      heartbeatAt: now,
      errorCode: null,
      errorMessage: null,
    },
  });

  return claimed.count === 1;
}

async function createOrReuseEditionContent(edition) {
  return prisma.$transaction(async (tx) => {
    const current = await tx.newsEdition.findFirst({
      where: {
        id: edition.id,
        organizationId: edition.organizationId,
        workspaceId: edition.workspaceId,
        status: "PROCESSING",
        approvalStatus: "APPROVED",
        leaseOwner: WORKER_ID,
      },
      select: {
        id: true,
        editionNumber: true,
        approvedById: true,
        bulletinScript: true,
        contentId: true,
      },
    });

    if (!current) {
      throw new Error("Approved edition is no longer owned by this worker.");
    }

    if (current.contentId) return current.contentId;

    if (!current.approvedById) {
      throw new Error("Approved edition has no valid approver identity.");
    }

    if (!current.bulletinScript?.trim()) {
      throw new Error("Approved edition has no prepared bulletin script.");
    }

    const content = await tx.content.create({
      data: {
        organizationId: edition.organizationId,
        workspaceId: edition.workspaceId,
        createdById: current.approvedById,
        title: `Live News Edition ${current.editionNumber}`,
        description: "Approved Live News bulletin submitted to Macus production.",
        type: "SCRIPT",
        status: "DRAFT",
        body: current.bulletinScript,
      },
      select: { id: true },
    });

    const linked = await tx.newsEdition.updateMany({
      where: {
        id: current.id,
        status: "PROCESSING",
        approvalStatus: "APPROVED",
        leaseOwner: WORKER_ID,
        contentId: null,
      },
      data: { contentId: content.id },
    });

    if (linked.count !== 1) {
      throw new Error("Could not atomically link the new Content record to its edition.");
    }

    return content.id;
  });
}

async function submitApprovedEditionToMacus(edition) {
  let leaseLost = false;
  let heartbeatBusy = false;
  const heartbeat = setInterval(async () => {
    if (heartbeatBusy || leaseLost) return;
    heartbeatBusy = true;
    try {
      const renewed = await renewNewsEditionLease({
        editionId: edition.id,
        workerId: WORKER_ID,
        leaseSeconds,
        prismaClient: prisma,
      });
      if (!renewed) leaseLost = true;
    } catch {
      leaseLost = true;
    } finally {
      heartbeatBusy = false;
    }
  }, Math.max(10000, leaseSeconds * 250));
  heartbeat.unref?.();

  const assertLeaseOwned = () => {
    if (leaseLost) {
      const error = new Error('Live News edition lease was lost; this worker must stop.');
      error.code = 'NEWS_EDITION_LEASE_LOST';
      throw error;
    }
  };

  try {
    // Recheck approval and ownership before creating content or submitting.
    const current = await prisma.newsEdition.findFirst({
      where: {
        id: edition.id,
        organizationId: edition.organizationId,
        workspaceId: edition.workspaceId,
        status: "PROCESSING",
        approvalStatus: "APPROVED",
        leaseOwner: WORKER_ID,
      },
      select: {
        approvedById: true,
        videoProjectId: true,
      },
    });

    if (!current) {
      throw new Error("Edition approval or worker ownership changed before Macus handoff.");
    }

    if (current.videoProjectId) {
      log("edition_already_linked_to_macus", {
        editionId: edition.id,
        videoProjectId: current.videoProjectId,
      });
      return;
    }

    assertLeaseOwned();
    const contentId = await createOrReuseEditionContent(edition);

    // Commercial placement and verification happen only after approval.
    const commercial = await placeEligibleLiveNewsCommercial({
      organizationId: edition.organizationId,
      workspaceId: edition.workspaceId,
      editionId: edition.id,
      prismaClient: prisma,
    });

    assertLeaseOwned();
    const commercialDurationSeconds = Number(
      commercial?.commercialDurationSeconds || 0,
    );

    if (
      !Number.isFinite(commercialDurationSeconds) ||
      commercialDurationSeconds < 0 ||
      commercialDurationSeconds > 180
    ) {
      throw new Error("Verified commercial runtime is invalid or exceeds the 180-second edition limit.");
    }

    const programmeDurationSeconds = Math.floor(1200 - commercialDurationSeconds);

    if (programmeDurationSeconds <= 0) {
      throw new Error("No editorial runtime remains after commercial placement.");
    }

    const commercialAssetIds = commercial?.placed
      ? (commercial.commercialAssetIds || [])
      : [];

    assertLeaseOwned();
    const production = await submitContentToProduction({
      contentId,
      organizationId: edition.organizationId,
      workspaceId: edition.workspaceId,
      userId: current.approvedById,
      settings: {
        programmeDurationSeconds,
        commercialAssetIds,
        commercialDurationSeconds,
        fps: 30,
        resolution: "1080p",
      },
      prismaClient: prisma,
    });

    if (!production?.project?.id || !production?.job?.id) {
      throw new Error("Macus did not return both a video project ID and render job ID.");
    }

    const {
      programmeDurationSeconds: handoffProgrammeDurationSeconds,
      commercialDurationSeconds: handoffCommercialDurationSeconds,
    } = resolveMacusHandoffDurations({
      reused: Boolean(production.reused),
      job: production.job,
      programmeDurationSeconds,
      commercialDurationSeconds,
      expectedCommercialDurationSeconds: commercialDurationSeconds,
    });

    const saved = await prisma.newsEdition.updateMany({
      where: {
        id: edition.id,
        status: "PROCESSING",
        approvalStatus: "APPROVED",
        leaseOwner: WORKER_ID,
      },
      data: {
        status: "QUEUED",
        contentId,
        videoProjectId: production.project.id,
        videoRenderJobId: production.job.id,
        programmeDurationSeconds: handoffProgrammeDurationSeconds,
        actualCommercialDurationSeconds: handoffCommercialDurationSeconds,
        actualNewsDurationSeconds: null,
        finalRenderedDurationSeconds: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        heartbeatAt: null,
        nextAttemptAt: null,
        errorCode: "MACUS_RENDER_QUEUED",
        errorMessage: "Approved edition has been submitted to Macus. Waiting for render completion.",
      },
    });

    if (saved.count !== 1) {
      throw new Error("Macus accepted the job, but the edition could not be updated with its project and job IDs.");
    }

    log("edition_submitted_to_macus", {
      editionId: edition.id,
      contentId,
      videoProjectId: production.project.id,
      videoRenderJobId: production.job.id,
      programmeDurationSeconds: handoffProgrammeDurationSeconds,
      commercialDurationSeconds: handoffCommercialDurationSeconds,
      reused: Boolean(production.reused),
    });
  } catch (error) {
    if (error?.code === "NEWS_EDITION_LEASE_LOST") {
      log("edition_lease_lost_worker_stopped", { editionId: edition.id });
      return;
    }
    const latest = await prisma.newsEdition.findUnique({
      where: { id: edition.id },
      select: { attemptCount: true, maxAttempts: true },
    });

    const terminal = latest && latest.attemptCount >= latest.maxAttempts;

    await prisma.newsEdition.updateMany({
      where: {
        id: edition.id,
        status: "PROCESSING",
        leaseOwner: WORKER_ID,
      },
      data: {
        status: terminal ? "FAILED" : "QUEUED",
        leaseOwner: null,
        leaseExpiresAt: null,
        heartbeatAt: null,
        nextAttemptAt: terminal ? null : new Date(Date.now() + 60000),
        errorCode: terminal ? "MACUS_HANDOFF_RETRY_LIMIT" : "MACUS_HANDOFF_FAILED",
        errorMessage: String(error?.message || error).slice(0, 2000),
      },
    });

    log("edition_macus_handoff_failed", {
      editionId: edition.id,
      terminal,
      message: String(error?.message || error).slice(0, 2000),
    });
  } finally {
    clearInterval(heartbeat);
  }
}

async function runCycle() {
  if (cycleRunning) return;
  cycleRunning = true;

  try {
    const workspaceCount = await ensureSchedulesAndAgents();
    const sourceResult = await pollSources();
    const leaseResult = await recoverExpiredLeases();

    const due = await prisma.newsEdition.findMany({
      where: {
        status: "SCHEDULED",
        scheduledAt: { lte: new Date(Date.now() + 20 * 60 * 1000) },
        OR: [
          { nextAttemptAt: null },
          { nextAttemptAt: { lte: new Date() } },
        ],
        ...(process.env.LIVE_NEWS_WORKSPACE_ID
          ? { workspaceId: process.env.LIVE_NEWS_WORKSPACE_ID }
          : {}),
        ...(process.env.LIVE_NEWS_ORGANIZATION_ID
          ? { organizationId: process.env.LIVE_NEWS_ORGANIZATION_ID }
          : {}),
      },
      orderBy: { scheduledAt: "asc" },
      take: 50,
    });

    let claimed = 0;

    for (const edition of due) {
      if (await claimEdition(edition)) {
        claimed += 1;
        await processEdition(edition);
      }
    }

    const approvedDue = await prisma.newsEdition.findMany({
      where: {
        status: "QUEUED",
        approvalStatus: "APPROVED",
        videoProjectId: null,
        OR: [
          { nextAttemptAt: null },
          { nextAttemptAt: { lte: new Date() } },
        ],
        ...(process.env.LIVE_NEWS_WORKSPACE_ID
          ? { workspaceId: process.env.LIVE_NEWS_WORKSPACE_ID }
          : {}),
        ...(process.env.LIVE_NEWS_ORGANIZATION_ID
          ? { organizationId: process.env.LIVE_NEWS_ORGANIZATION_ID }
          : {}),
      },
      orderBy: { scheduledAt: "asc" },
      take: 25,
    });

    let macusHandoffs = 0;

    for (const edition of approvedDue) {
      if (await claimApprovedEdition(edition)) {
        macusHandoffs += 1;
        await submitApprovedEditionToMacus(edition);
      }
    }

    log("cycle_completed", {
      workspaceCount,
      sourceResult,
      leaseResult,
      editionsClaimed: claimed,
      approvedEditionsFound: approvedDue.length,
      macusHandoffs,
    });
  } catch (error) {
    log("cycle_failed", {
      message: String(error?.message || error).slice(0, 2000),
    });
  } finally {
    cycleRunning = false;
  }
}
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  log("shutdown_started", { signal });
  await prisma.$disconnect();
  log("shutdown_completed");
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

await runCycle();
if (process.argv.includes("--once")) {
  await prisma.$disconnect();
} else {
  while (!stopping) {
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    await runCycle();
  }
}



