import express from "express";
import { authenticateToken } from "../middleware/auth.middleware.js";
import {
  acceptOrganizationInvitation,
  createOrganizationInvitation,
  listAssignableOrganizationRoles,
  listOrganizationInvitations,
  revokeOrganizationInvitation,
} from "../services/organization-invitation.service.js";

function serviceError(res, error, fallbackMessage) {
  const statusCode =
    Number.isInteger(error.statusCode) &&
    error.statusCode >= 400 &&
    error.statusCode <= 503
      ? error.statusCode
      : 500;

  return res.status(statusCode).json({
    success: false,
    message: statusCode === 500 ? fallbackMessage : error.message,
  });
}

export function createOrganizationInvitationsRouter({
  authenticate = authenticateToken,
  createInvitation = createOrganizationInvitation,
  listAssignableRoles = listAssignableOrganizationRoles,
  listInvitations = listOrganizationInvitations,
  revokeInvitation = revokeOrganizationInvitation,
  acceptInvitation = acceptOrganizationInvitation,
} = {}) {
  const router = express.Router();

  const requireOrganizationContext = (req, res, next) => {
    const organizationId = req.headers["x-organization-id"];

    if (typeof organizationId !== "string" || !organizationId.trim()) {
      return res.status(400).json({
        success: false,
        message: "Organisation context is required.",
      });
    }

    req.organizationId = organizationId.trim();
    return next();
  };

  const optionalAuthentication = (req, res, next) => {
    if (!req.headers.authorization) return next();
    return authenticate(req, res, next);
  };

  router.get(
    "/roles",
    authenticate,
    requireOrganizationContext,
    async (req, res) => {
      try {
        const roles = await listAssignableRoles({
          organizationId: req.organizationId,
          requestingUserId: req.user.id,
        });

        return res.status(200).json({ success: true, roles });
      } catch (error) {
        return serviceError(res, error, "Assignable organisation roles could not be loaded.");
      }
    }
  );
  router.get(
    "/invitations",
    authenticate,
    requireOrganizationContext,
    async (req, res) => {
      try {
        const invitations = await listInvitations({
          organizationId: req.organizationId,
          requestingUserId: req.user.id,
        });

        return res.status(200).json({ success: true, invitations });
      } catch (error) {
        return serviceError(res, error, "Organisation invitations could not be loaded.");
      }
    }
  );

  router.post(
    "/invitations",
    authenticate,
    requireOrganizationContext,
    async (req, res) => {
      try {
        const invitation = await createInvitation({
          organizationId: req.organizationId,
          workspaceId:
            typeof req.body?.workspaceId === "string" && req.body.workspaceId.trim()
              ? req.body.workspaceId.trim()
              : null,
          invitedById: req.user.id,
          email: req.body?.email,
          roleId: req.body?.roleId,
          ipAddress: req.ip,
          userAgent: req.get("user-agent") || null,
        });

        return res.status(201).json({ success: true, invitation });
      } catch (error) {
        return serviceError(res, error, "The organisation invitation could not be created.");
      }
    }
  );

  router.delete(
    "/invitations/:invitationId",
    authenticate,
    requireOrganizationContext,
    async (req, res) => {
      try {
        const result = await revokeInvitation({
          organizationId: req.organizationId,
          invitationId: req.params.invitationId,
          requestingUserId: req.user.id,
          ipAddress: req.ip,
          userAgent: req.get("user-agent") || null,
        });

        return res.status(200).json({ success: true, ...result });
      } catch (error) {
        return serviceError(res, error, "The organisation invitation could not be revoked.");
      }
    }
  );

  router.post(
    "/invitations/accept",
    optionalAuthentication,
    async (req, res) => {
      try {
        const result = await acceptInvitation({
          token: req.body?.token,
          firstName: req.body?.firstName,
          lastName: req.body?.lastName,
          password: req.body?.password,
          authenticatedUserId: req.user?.id ?? null,
        });

        return res.status(200).json({ success: true, ...result });
      } catch (error) {
        return serviceError(res, error, "The organisation invitation could not be accepted.");
      }
    }
  );

  return router;
}

export default createOrganizationInvitationsRouter();