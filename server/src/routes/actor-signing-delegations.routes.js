import express from "express";
import { authenticateToken } from "../middleware/auth.middleware.js";
import { requirePermission } from "../middleware/authorization.middleware.js";
import {
  grantActorSigningDelegation,
  revokeActorSigningDelegation,
  listActorSigningDelegations,
} from "../services/actor-signing-delegation.service.js";

const router = express.Router({ mergeParams: true });

function context(req) {
  if (!req.organizationId || !req.workspaceId || !req.user?.id || !req.params.actorId) {
    const error = new Error("Authenticated organisation, workspace, user and Actor context are required.");
    error.statusCode = 403;
    throw error;
  }

  return {
    organizationId: req.organizationId,
    workspaceId: req.workspaceId,
    actorId: req.params.actorId,
    actingUserId: req.user.id,
    ipAddress: req.ip || null,
    userAgent: req.get("user-agent") || null,
  };
}

router.use(authenticateToken, requirePermission("actors.manage"));

router.get("/", async (req, res) => {
  try {
    const delegations = await listActorSigningDelegations({
      ...context(req),
      includeInactive: req.query.includeInactive === "true",
    });

    return res.json({ success: true, delegations });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message,
    });
  }
});

router.post("/", async (req, res) => {
  try {
    const delegation = await grantActorSigningDelegation({
      ...context(req),
      signerUserId: req.body?.signerUserId,
      reason: req.body?.reason,
      expiresAt: req.body?.expiresAt ?? null,
    });

    return res.status(201).json({ success: true, delegation });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message,
    });
  }
});

router.post("/:delegationId/revoke", async (req, res) => {
  try {
    const delegation = await revokeActorSigningDelegation({
      ...context(req),
      delegationId: req.params.delegationId,
      reason: req.body?.reason,
    });

    return res.json({ success: true, delegation });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message,
    });
  }
});

export default router;