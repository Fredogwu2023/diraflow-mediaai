import express from "express";
import { prisma } from "../lib/prisma.js";
import { authenticateToken } from "../middleware/auth.middleware.js";
import { requirePermission } from "../middleware/authorization.middleware.js";
import {
  addNewsSource,
  ingestNewsSource,
  listNewsWorkspace,
  transitionNewsStory,
  ensureNewsEditionSchedule,
  updateNewsSource,
  prepareJunadosBulletin,
  decideNewsEditionApproval,
} from "../services/live-news.service.js";

import {
  listCommercialCampaigns,
  createCommercialCampaign,
  reviewCommercialCampaignPolicy,
  approveCommercialCampaign,
  rejectCommercialCampaign,
} from "../services/commercial-campaign.service.js";


const router = express.Router();

function context(req) {
  const organizationId = req.organizationId;
  const workspaceId = req.workspaceId;
  const userId = req.user?.id;
  if (!organizationId || !workspaceId || !userId) {
    const error = new Error("Authenticated workspace context is required.");
    error.statusCode = 403;
    throw error;
  }
  return { organizationId, workspaceId, userId };
}

function sendError(res, error) {
  const status = Number.isInteger(error.statusCode) ? error.statusCode : 500;
  if (status >= 500) console.error("Live News API error:", error);
  return res.status(status).json({
    success: false,
    error: status >= 500 ? "Live News request failed." : error.message,
  });
}

export function createNewsStoryStatusPermission(requirePermissionMiddleware = requirePermission) {
  return (req, res, next) => {
    const status = req.body?.status;
    const permission = status === "NEEDS_REVIEW"
      ? "content.create"
      : status === "APPROVED"
        ? "content.approve"
        : "content.review";

    return requirePermissionMiddleware(permission)(req, res, next);
  };
}
export function createNewsEditionDecisionPermission(decision, requirePermissionMiddleware = requirePermission) {
  const permission = decision === "APPROVED"
    ? "content.approve"
    : decision === "REJECTED"
      ? "content.approve"
      : null;

  if (!permission) throw new Error("Invalid news edition decision.");

  return requirePermissionMiddleware(permission);
}
router.use(authenticateToken);

router.get("/", requirePermission("content.read"), async (req, res) => {
  try {
    const scope = context(req);
    const data = await listNewsWorkspace(scope);
    res.json({ success: true, ...data });
  } catch (error) {
    sendError(res, error);
  }
});

router.get("/scheduler-health", requirePermission("content.read"), async (req, res) => {
  try {
    const scope = context(req);
    const tenant = { organizationId: scope.organizationId, workspaceId: scope.workspaceId };
    const [due, processing, failed, held, completed] = await Promise.all([
      prisma.newsEdition.count({ where: { ...tenant, status: "SCHEDULED", scheduledAt: { lte: new Date() } } }),
      prisma.newsEdition.count({ where: { ...tenant, status: "PROCESSING" } }),
      prisma.newsEdition.count({ where: { ...tenant, status: "FAILED" } }),
      prisma.newsEdition.count({ where: { ...tenant, status: "HELD" } }),
      prisma.newsEdition.count({ where: { ...tenant, status: "COMPLETED" } }),
    ]);
    res.json({
      success: true,
      scheduler: "live-news-worker",
      timezone: "Africa/Lagos",
      editionHours: [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22],
      due,
      processing,
      failed,
      held,
      completed,
    });
  } catch (error) {
    sendError(res, error);
  }
});

router.post("/sources", requirePermission("news.sources.manage"), async (req, res) => {
  try {
    const source = await addNewsSource({ ...context(req), ...req.body });
    res.status(201).json({ success: true, source });
  } catch (error) {
    sendError(res, error);
  }
});

router.post("/sources/:sourceId/ingest", requirePermission("news.sources.manage"), async (req, res) => {
  try {
    const scope = context(req);
    const result = await ingestNewsSource({ ...scope, sourceId: req.params.sourceId });
    res.json({ success: true, ...result });
  } catch (error) {
    sendError(res, error);
  }
});

router.post("/stories/:storyId/status", createNewsStoryStatusPermission(), async (req, res) => {
  try {
    const scope = context(req);
    const story = await transitionNewsStory({
      ...scope,
      storyId: req.params.storyId,
      status: req.body?.status,
      evidence: req.body?.evidence,
      confidence: req.body?.confidence,
      note: req.body?.note,
    });
    res.json({ success: true, story });
  } catch (error) {
    sendError(res, error);
  }
});

router.post("/schedule/ensure", requirePermission("content.create"), async (req, res) => {
  try {
    await ensureNewsEditionSchedule(context(req));
    res.json({ success: true, timezone: "Africa/Lagos", editionHours: [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22] });
  } catch (error) {
    sendError(res, error);
  }
});

router.patch("/sources/:sourceId", requirePermission("news.sources.manage"), async (req, res) => {
  try {
    const source = await updateNewsSource({
      ...context(req),
      sourceId: req.params.sourceId,
      pollingEnabled: req.body?.pollingEnabled,
      pollIntervalSeconds: req.body?.pollIntervalSeconds,
    });
    res.json({ success: true, source });
  } catch (error) {
    sendError(res, error);
  }
});

router.post("/editions/:editionId/prepare", requirePermission("content.review"), async (req, res) => {
  try {
    const scope = context(req);
    const result = await prepareJunadosBulletin({
      organizationId: scope.organizationId,
      workspaceId: scope.workspaceId,
      editionId: req.params.editionId,
    });
    res.json({ success: true, ...result });
  } catch (error) {
    sendError(res, error);
  }
});

router.post("/editions/:editionId/approve", createNewsEditionDecisionPermission("APPROVED"), async (req, res) => {
  try {
    const scope = context(req);
    const edition = await decideNewsEditionApproval({
      organizationId: scope.organizationId,
      workspaceId: scope.workspaceId,
      editionId: req.params.editionId,
      userId: scope.userId,
      decision: "APPROVED",
      note: req.body?.note,
      ipAddress: req.ip,
      userAgent: req.get("user-agent") || null,
    });
    res.json({ success: true, edition });
  } catch (error) {
    sendError(res, error);
  }
});

router.post("/editions/:editionId/reject", createNewsEditionDecisionPermission("REJECTED"), async (req, res) => {
  try {
    const scope = context(req);
    const edition = await decideNewsEditionApproval({
      organizationId: scope.organizationId,
      workspaceId: scope.workspaceId,
      editionId: req.params.editionId,
      userId: scope.userId,
      decision: "REJECTED",
      note: req.body?.note,
      ipAddress: req.ip,
      userAgent: req.get("user-agent") || null,
    });
    res.json({ success: true, edition });
  } catch (error) {
    sendError(res, error);
  }
});
router.get("/commercial-campaigns", requirePermission("commercial.read"), async (req, res) => {
  try {
    const scope = context(req);
    const campaigns = await listCommercialCampaigns(scope);
    res.json({ success: true, campaigns });
  } catch (error) {
    sendError(res, error);
  }
});

router.post("/commercial-campaigns", requirePermission("commercial.create"), async (req, res) => {
  try {
    const scope = context(req);
    const campaign = await createCommercialCampaign({
      ...scope,
      advertiserName: req.body?.advertiserName,
      name: req.body?.name,
      creativeAssetId: req.body?.creativeAssetId,
      advertiserType: req.body?.advertiserType,
      advertisingPurpose: req.body?.advertisingPurpose,
      advertDescription: req.body?.advertDescription,
      startsAt: req.body?.startsAt,
      endsAt: req.body?.endsAt,
      ipAddress: req.ip,
      userAgent: req.get("user-agent") || null,
    });
    res.status(201).json({ success: true, campaign });
  } catch (error) {
    sendError(res, error);
  }
});

router.post("/commercial-campaigns/:campaignId/policy-review", requirePermission("commercial.review"), async (req, res) => {
  try {
    const scope = context(req);
    const campaign = await reviewCommercialCampaignPolicy({
      ...scope,
      campaignId: req.params.campaignId,
      decision: req.body?.decision,
      reason: req.body?.reason,
      ipAddress: req.ip,
      userAgent: req.get("user-agent") || null,
    });
    res.json({ success: true, campaign });
  } catch (error) {
    sendError(res, error);
  }
});

router.post("/commercial-campaigns/:campaignId/approve", requirePermission("commercial.approve"), async (req, res) => {
  try {
    const scope = context(req);
    const campaign = await approveCommercialCampaign({
      ...scope,
      campaignId: req.params.campaignId,
      ipAddress: req.ip,
      userAgent: req.get("user-agent") || null,
    });
    res.json({ success: true, campaign });
  } catch (error) {
    sendError(res, error);
  }
});

router.post("/commercial-campaigns/:campaignId/reject", requirePermission("commercial.approve"), async (req, res) => {
  try {
    const scope = context(req);
    const campaign = await rejectCommercialCampaign({
      ...scope,
      campaignId: req.params.campaignId,
      reason: req.body?.reason,
      ipAddress: req.ip,
      userAgent: req.get("user-agent") || null,
    });
    res.json({ success: true, campaign });
  } catch (error) {
    sendError(res, error);
  }
});
export default router;




