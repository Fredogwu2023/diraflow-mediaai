import express from "express";
import { prisma } from "../lib/prisma.js";
import { authenticateToken } from "../middleware/auth.middleware.js";
import { requirePermission } from "../middleware/authorization.middleware.js";

const router = express.Router();

function scope(req) {
  if (!req.organizationId || !req.workspaceId || !req.user?.id) {
    const error = new Error("Authenticated workspace context is required.");
    error.statusCode = 403;
    throw error;
  }
  return {
    organizationId: req.organizationId,
    workspaceId: req.workspaceId,
    userId: req.user.id,
  };
}

router.use(authenticateToken);

router.get("/preferences", requirePermission("content.read"), async (req, res) => {
  try {
    const { organizationId, workspaceId, userId } = scope(req);
    const preferences = await prisma.studioMediaPreference.findMany({
      where: { organizationId, workspaceId, userId },
      orderBy: [{ lastViewedAt: "desc" }],
    });
    res.json({ success: true, preferences });
  } catch (error) {
    res.status(error.statusCode || 500).json({ success: false, message: error.message });
  }
});

router.post("/preferences/view", requirePermission("content.read"), async (req, res) => {
  try {
    const context = scope(req);
    const mediaAssetId = typeof req.body?.mediaAssetId === "string" ? req.body.mediaAssetId : null;
    const externalUrl = typeof req.body?.externalUrl === "string" ? req.body.externalUrl.trim() : null;
    const title = typeof req.body?.title === "string" ? req.body.title.trim().slice(0, 200) : null;
    if (!mediaAssetId && !externalUrl) {
      return res.status(400).json({ success: false, message: "A media asset or external URL is required." });
    }
    if (mediaAssetId) {
      const asset = await prisma.mediaAsset.findFirst({
        where: { id: mediaAssetId, organizationId: context.organizationId, workspaceId: context.workspaceId, status: "AVAILABLE" },
        select: { id: true, originalFilename: true },
      });
      if (!asset) return res.status(404).json({ success: false, message: "Media asset was not found in this workspace." });
    }
    const where = mediaAssetId
      ? { organizationId: context.organizationId, workspaceId: context.workspaceId, userId: context.userId, mediaAssetId }
      : null;
    let preference;

    if (where) {
      preference = await prisma.studioMediaPreference.upsert({
        where: { organizationId_workspaceId_userId_mediaAssetId: { ...where } },
        create: { ...context, mediaAssetId, title },
        update: { lastViewedAt: new Date(), viewCount: { increment: 1 }, title },
      });
    } else {
      const existing = await prisma.studioMediaPreference.findFirst({
        where: { ...context, externalUrl },
      });

      preference = existing
        ? await prisma.studioMediaPreference.update({
            where: { id: existing.id },
            data: { lastViewedAt: new Date(), viewCount: { increment: 1 }, title },
          })
        : await prisma.studioMediaPreference.create({
            data: { ...context, externalUrl, title },
          });
    }
    res.json({ success: true, preference });
  } catch (error) {
    res.status(error.statusCode || 500).json({ success: false, message: error.message });
  }
});

router.post("/preferences/favourite", requirePermission("content.read"), async (req, res) => {
  try {
    const context = scope(req);
    const preferenceId = typeof req.body?.preferenceId === "string" ? req.body.preferenceId : null;
    const isFavourite = typeof req.body?.isFavourite === "boolean" ? req.body.isFavourite : null;
    if (!preferenceId || isFavourite === null) {
      return res.status(400).json({ success: false, message: "Preference ID and isFavourite are required." });
    }
    const preference = await prisma.studioMediaPreference.updateMany({
      where: { id: preferenceId, organizationId: context.organizationId, workspaceId: context.workspaceId, userId: context.userId },
      data: { isFavourite },
    });
    if (preference.count !== 1) return res.status(404).json({ success: false, message: "Preference was not found." });
    res.json({ success: true, isFavourite });
  } catch (error) {
    res.status(error.statusCode || 500).json({ success: false, message: error.message });
  }
});

export default router;
