import express from "express";
import { authenticateToken } from "../middleware/auth.middleware.js";
import { requirePermission } from "../middleware/authorization.middleware.js";
import {
  createActorConsent,
  revokeActorConsent,
  listActorConsents,
} from "../services/actor-consent.service.js";

const router = express.Router();

function context(req) {
  if (!req.organizationId || !req.workspaceId || !req.user?.id) {
    const error = new Error("Authenticated workspace context is required.");
    error.statusCode = 403;
    throw error;
  }
  return { organizationId: req.organizationId, workspaceId: req.workspaceId, userId: req.user.id };
}

router.use(authenticateToken);

router.get("/", requirePermission("actors.read"), async (req, res) => {
  try {
    const consents = await listActorConsents({ ...context(req), actorId: req.query.actorId });
    res.json({ success: true, consents });
  } catch (error) {
    res.status(error.statusCode || 500).json({ success: false, message: error.message });
  }
});

router.post("/", requirePermission("actors.consent.manage"), async (req, res) => {
  try {
    const consent = await createActorConsent({ ...context(req), ...req.body });
    res.status(201).json({ success: true, consent });
  } catch (error) {
    res.status(error.statusCode || 500).json({ success: false, message: error.message });
  }
});

router.post("/:consentId/revoke", requirePermission("actors.consent.manage"), async (req, res) => {
  try {
    const consent = await revokeActorConsent({ ...context(req), consentId: req.params.consentId });
    res.json({ success: true, consent });
  } catch (error) {
    res.status(error.statusCode || 500).json({ success: false, message: error.message });
  }
});

export default router;
