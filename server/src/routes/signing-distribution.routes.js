import express from "express";
import { authenticateToken } from "../middleware/auth.middleware.js";
import { createRequireSigningPermission } from "../middleware/signing-authorization.middleware.js";
import {
  distributeCompletedSigningAgreement,
  retryFailedSigningDelivery,
} from "../services/signing-distribution.service.js";

export function createSigningDistributionHandler({
  distribute = distributeCompletedSigningAgreement,
} = {}) {
  return async function signingDistributionHandler(req, res) {
    try {
      const result = await distribute({
        organizationId: req.organizationId,
        envelopeId: req.params.envelopeId,
        distributedById: req.user.id,
      });

      return res.status(result.success ? 200 : 207).json(result);
    } catch (error) {
      const statusCode = [400, 404, 409].includes(error.statusCode)
        ? error.statusCode
        : 500;

      if (statusCode === 500) {
        console.error("Completed agreement distribution failed:", error);
      }

      return res.status(statusCode).json({
        success: false,
        message: statusCode === 500
          ? "The completed agreement distribution could not be processed."
          : error.message,
      });
    }
  };
}

export function createSigningDeliveryRetryHandler({
  retry = retryFailedSigningDelivery,
} = {}) {
  return async function signingDeliveryRetryHandler(req, res) {
    try {
      const result = await retry({
        organizationId: req.organizationId,
        envelopeId: req.params.envelopeId,
        deliveryId: req.params.deliveryId,
        distributedById: req.user.id,
      });

      return res.status(result.success ? 200 : 207).json(result);
    } catch (error) {
      const statusCode = [400, 404, 409, 503].includes(error.statusCode)
        ? error.statusCode
        : 500;

      if (statusCode === 500) {
        console.error("Failed signing delivery retry failed:", error);
      }

      return res.status(statusCode).json({
        success: false,
        message: statusCode === 500
          ? "The failed signing delivery could not be retried."
          : error.message,
      });
    }
  };
}
const router = express.Router();

router.post(
  "/envelopes/:envelopeId/distribution",
  authenticateToken,
  createRequireSigningPermission("signing.documents.distribute", {
    organizationAdminOnly: true,
  }),
  createSigningDistributionHandler()
);

router.post(
  "/envelopes/:envelopeId/deliveries/:deliveryId/retry",
  authenticateToken,
  createRequireSigningPermission("signing.documents.distribute", {
    organizationAdminOnly: true,
  }),
  createSigningDeliveryRetryHandler()
);

router.use((error, _req, res, _next) => {
  console.error("Signing distribution middleware failed:", error);

  return res.status(500).json({
    success: false,
    message: "The signing distribution request could not be processed.",
  });
});

export default router;