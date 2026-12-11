import { prisma } from "../lib/prisma.js";
import { hasOrganizationSigningAccess } from "../services/organization-signing-access.service.js";

export function createRequireOrganizationSigningAccess(
  {
    requireAccess = true,
    checkAccess = hasOrganizationSigningAccess,
    ignoreWorkspace = false,
  } = {},
  db = prisma,
) {
  return async function requireOrganizationSigningAccess(req, res, next) {
    try {
      const userId = req.user?.id ?? req.user?.userId;
      const organizationId = req.headers["x-organization-id"];
      const workspaceId = ignoreWorkspace ? null : (req.headers["x-workspace-id"] || null);

      if (!userId) {
        return res.status(401).json({ error: "Authentication required." });
      }

      if (!organizationId) {
        return res.status(400).json({
          error: "Organization context is required.",
        });
      }

      const organization = await db.organization.findFirst({
        where: { id: organizationId, isActive: true },
        select: { id: true },
      });

      if (!organization) {
        return res.status(403).json({
          error: "Organization access denied.",
        });
      }

      const membership = await db.organizationMember.findFirst({
        where: { userId, organizationId },
        select: { id: true },
      });

      if (!membership) {
        return res.status(403).json({
          error: "Organization membership required.",
        });
      }

      if (workspaceId) {
        const workspace = await db.workspace.findFirst({
          where: {
            id: workspaceId,
            organizationId,
            isActive: true,
          },
          select: { id: true },
        });

        if (!workspace) {
          return res.status(403).json({
            error: "Workspace access denied.",
          });
        }

        const workspaceMembership = await db.workspaceMember.findFirst({
          where: { userId, workspaceId },
          select: { id: true },
        });

        if (!workspaceMembership) {
          return res.status(403).json({
            error: "Workspace membership required.",
          });
        }
      }

      if (requireAccess) {
        const authorised = await checkAccess({
          organizationId,
          userId,
          prismaClient: db,
        });

        if (!authorised) {
          return res.status(403).json({
            error: "Organisation signing-history access denied.",
          });
        }
      }

      req.organizationId = organizationId;
      req.workspaceId = workspaceId;

      return next();
    } catch (error) {
      return next(error);
    }
  };
}