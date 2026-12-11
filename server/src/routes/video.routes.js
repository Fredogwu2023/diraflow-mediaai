import express from "express";
import { prisma } from "../lib/prisma.js";
import { authenticateToken } from "../middleware/auth.middleware.js";
import { requirePermission } from "../middleware/authorization.middleware.js";
import { requireProductionApprovalAuthority } from "../middleware/production-approval.middleware.js";
import {
  createVideoProject,
  queueVideoRender,
  getVideoProject,
  getVideoRenderJob,
  cancelVideoRender,
  submitContentToProduction,
  getContentProductionStatus,
  listApprovedCommercialAssets,
  inspectApprovedCommercialAssets,
} from "../services/video.service.js";

const router = express.Router();

function requestContext(req) {
  const organizationId = req.organizationId;
  const workspaceId = req.workspaceId;
  const userId = req.user?.id ?? req.user?.userId ?? req.userId;

  if (!organizationId || !workspaceId || !userId) {
    const error = new Error("Authenticated user and validated workspace context are required.");
    error.statusCode = 403;
    throw error;
  }

  return { organizationId, workspaceId, userId };
}

function sendError(res, error) {
  const status = Number.isInteger(error.statusCode) ? error.statusCode : 500;
  if (status >= 500) {
    console.error("Video API error:", error);
  }
  return res.status(status).json({
    error: status >= 500 ? "Video service request failed." : error.message,
  });
}

router.use(authenticateToken);

router.get(
  "/commercial-assets",
  requirePermission("content.read"),
  async (req, res) => {
    try {
      const { organizationId, workspaceId } = requestContext(req);
      const limit = Number(req.query.limit ?? 20);
      const offset = Number(req.query.offset ?? 0);
      const search = typeof req.query.search === "string"
        ? req.query.search.trim()
        : "";
      const assets = await listApprovedCommercialAssets({
        organizationId,
        workspaceId,
        search,
        limit,
        offset,
      });
      const hasMore = assets.length > limit;
      const page = hasMore ? assets.slice(0, limit) : assets;
      return res.json({
        success: true,
        assets: page,
        hasMore,
        nextOffset: hasMore ? offset + page.length : null,
      });
    } catch (error) {
      return sendError(res, error);
    }
  }
);

router.post(
  "/commercial-assets/inspect",
  requirePermission("content.read"),
  async (req, res) => {
    try {
      const { organizationId, workspaceId } = requestContext(req);
      const assets = await inspectApprovedCommercialAssets({
        assetIds: req.body?.assetIds,
        organizationId,
        workspaceId,
      });
      return res.json({
        success: true,
        assets: assets.map((asset) => ({
          id: asset.id,
          contentId: asset.contentId,
          contentTitle: asset.contentTitle,
          originalFilename: asset.originalFilename,
          mimeType: asset.mimeType,
          sourceDurationSeconds: asset.sourceDurationSeconds,
          durationSeconds: asset.durationSeconds,
          durationFrames: asset.durationFrames,
        })),
      });
    } catch (error) {
      return sendError(res, error);
    }
  }
);

router.post(
  "/content/:contentId/production",
  requirePermission("production.approve"),
  requireProductionApprovalAuthority,
  async (req, res) => {
    try {
      const { organizationId, workspaceId, userId } = requestContext(req);
      const result = await submitContentToProduction({
        contentId: req.params.contentId,
        organizationId,
        workspaceId,
        userId,
        settings: req.body?.settings || {},
        requireApprovedContent: true,
      });
      const production = await getContentProductionStatus({
        contentId: req.params.contentId,
        organizationId,
        workspaceId,
      });

      return res.status(result.reused ? 200 : 202).json({
        success: true,
        reused: result.reused,
        production,
      });
    } catch (error) {
      return sendError(res, error);
    }
  }
);

router.get(
  "/content/:contentId/production",
  requirePermission("content.read"),
  async (req, res) => {
    try {
      const { organizationId, workspaceId } = requestContext(req);
      const production = await getContentProductionStatus({
        contentId: req.params.contentId,
        organizationId,
        workspaceId,
      });
      return res.json({ success: true, production });
    } catch (error) {
      return sendError(res, error);
    }
  }
);

router.post(
  "/projects",
  requirePermission("content.create"),
  async (req, res) => {
    try {
      const context = requestContext(req);
      const project = await createVideoProject({
        ...context,
        title: req.body?.title,
        description: req.body?.description,
        config: req.body?.config,
      });
      return res.status(201).json({ project });
    } catch (error) {
      return sendError(res, error);
    }
  }
);

router.get(
  "/projects",
  requirePermission("content.read"),
  async (req, res) => {
    try {
      const { organizationId, workspaceId } = requestContext(req);
      const projects = await prisma.videoProject.findMany({
        where: { organizationId, workspaceId },
        orderBy: { createdAt: "desc" },
        take: 100,
        select: { id: true, title: true, status: true, programmeDurationSeconds: true, createdAt: true },
      });
      return res.json({ projects });
    } catch (error) {
      return sendError(res, error);
    }
  }
);

router.get(
  "/projects/:projectId",
  requirePermission("content.read"),
  async (req, res) => {
    try {
      const { organizationId, workspaceId } = requestContext(req);
      const project = await getVideoProject({
        projectId: req.params.projectId,
        organizationId,
        workspaceId,
      });

      if (!project) {
        return res.status(404).json({ error: "Video project not found." });
      }

      return res.json({ project });
    } catch (error) {
      return sendError(res, error);
    }
  }
);

router.post(
  "/projects/:projectId/render",
  requirePermission("content.create"),
  async (req, res) => {
    try {
      const context = requestContext(req);
      const job = await queueVideoRender({
        projectId: req.params.projectId,
        ...context,
      });
      return res.status(202).json({ job });
    } catch (error) {
      return sendError(res, error);
    }
  }
);

router.get(
  "/jobs/:jobId",
  requirePermission("content.read"),
  async (req, res) => {
    try {
      const { organizationId, workspaceId } = requestContext(req);
      const job = await getVideoRenderJob({
        jobId: req.params.jobId,
        organizationId,
        workspaceId,
      });

      if (!job) {
        return res.status(404).json({ error: "Video render job not found." });
      }

      const progress = job.totalSegments > 0
        ? Math.round((job.completedSegments / job.totalSegments) * 100)
        : 0;

      return res.json({ job, progress });
    } catch (error) {
      return sendError(res, error);
    }
  }
);

router.post(
  "/jobs/:jobId/cancel",
  requirePermission("content.create"),
  async (req, res) => {
    try {
      const { organizationId, workspaceId } = requestContext(req);
      const job = await cancelVideoRender({
        jobId: req.params.jobId,
        organizationId,
        workspaceId,
      });
      return res.json({ job });
    } catch (error) {
      return sendError(res, error);
    }
  }
);

export default router;

