import express from "express";
import { authenticateToken } from "../middleware/auth.middleware.js";
import { requirePermission } from "../middleware/authorization.middleware.js";
import {
  listActors,
  createActor,
  updateActor,
} from "../services/actor.service.js";

const router = express.Router();

function context(req) {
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

router.get("/", requirePermission("actors.read"), async (req, res) => {
  try {
    const actors = await listActors({
      ...context(req),
      includeInactive: req.query.includeInactive === "true",
    });

    return res.json({ success: true, actors });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message,
    });
  }
});

router.post("/", requirePermission("actors.create"), async (req, res) => {
  try {
    const actor = await createActor({
      ...context(req),
      displayName: req.body?.displayName,
      description: req.body?.description,
    });

    return res.status(201).json({ success: true, actor });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message,
    });
  }
});

router.patch("/:actorId", requirePermission("actors.manage"), async (req, res) => {
  try {
    const actor = await updateActor({
      ...context(req),
      actorId: req.params.actorId,
      displayName: req.body?.displayName,
      description: req.body?.description,
      isActive: req.body?.isActive,
      responsibleManagerId: req.body?.responsibleManagerId,
    });

    return res.json({ success: true, actor });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message,
    });
  }
});

export default router;
