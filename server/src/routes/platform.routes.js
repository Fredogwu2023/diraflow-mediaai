import express from "express";
import { authenticateToken } from "../middleware/auth.middleware.js";
import { prisma } from "../lib/prisma.js";
import { isActivePlatformAdministrator } from "../services/platform-admin-authority.service.js";

export function createPlatformOverviewHandler({
  prismaClient = prisma,
  checkPlatformAdministrator = isActivePlatformAdministrator,
} = {}) {
  return async (req, res) => {
    if (!req.user?.id) {
      return res.status(401).json({
        success: false,
        message: "Authentication is required.",
      });
    }

    try {
      const authorised = await checkPlatformAdministrator(
        prismaClient,
        req.user.id
      );

      if (!authorised) {
        return res.status(403).json({
          success: false,
          message: "Active platform administrator access is required.",
        });
      }

      const [
        organisationsTotal,
        organisationsActive,
        workspacesTotal,
        workspacesActive,
        usersTotal,
        usersActive,
        administratorsActive,
        administratorsSuspended,
        administratorsRevoked,
      ] = await Promise.all([
        prismaClient.organization.count(),
        prismaClient.organization.count({ where: { isActive: true } }),
        prismaClient.workspace.count(),
        prismaClient.workspace.count({ where: { isActive: true } }),
        prismaClient.user.count(),
        prismaClient.user.count({ where: { isActive: true } }),
        prismaClient.platformAdministrator.count({ where: { status: "ACTIVE" } }),
        prismaClient.platformAdministrator.count({ where: { status: "SUSPENDED" } }),
        prismaClient.platformAdministrator.count({ where: { status: "REVOKED" } }),
      ]);

      return res.json({
        success: true,
        overview: {
          organisations: {
            total: organisationsTotal,
            active: organisationsActive,
            inactive: organisationsTotal - organisationsActive,
          },
          workspaces: {
            total: workspacesTotal,
            active: workspacesActive,
            inactive: workspacesTotal - workspacesActive,
          },
          users: {
            total: usersTotal,
            active: usersActive,
            inactive: usersTotal - usersActive,
          },
          platformAdministrators: {
            active: administratorsActive,
            suspended: administratorsSuspended,
            revoked: administratorsRevoked,
            total:
              administratorsActive +
              administratorsSuspended +
              administratorsRevoked,
          },
        },
      });
    } catch {
      return res.status(500).json({
        success: false,
        message: "Platform overview could not be loaded.",
      });
    }
  };
}

const router = express.Router();

router.use(authenticateToken);
router.get("/overview", createPlatformOverviewHandler());

export default router;