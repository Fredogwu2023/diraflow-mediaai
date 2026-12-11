import { prisma } from "../lib/prisma.js";

export function createRequirePermission(db = prisma) {
  return function requirePermission(permissionName) {
    return async (req, res, next) => {
      try {
        if (!req.user?.id) {
          return res.status(401).json({
            success: false,
            message: "Authentication is required.",
          });
        }

        const organizationId = req.headers["x-organization-id"];
        const workspaceId = req.headers["x-workspace-id"];

        if (!organizationId || !workspaceId) {
          return res.status(400).json({
            success: false,
            message: "Organisation and workspace context are required.",
          });
        }

        // Validate the requested tenant context before any access bypass.
        const organization = await db.organization.findFirst({
          where: {
            id: organizationId,
            isActive: true,
          },
        });

        if (!organization) {
          return res.status(403).json({
            success: false,
            message: "The requested organisation is unavailable.",
          });
        }

        const workspace = await db.workspace.findFirst({
          where: {
            id: workspaceId,
            organizationId,
            isActive: true,
          },
        });

        if (!workspace) {
          return res.status(403).json({
            success: false,
            message: "The requested workspace is unavailable.",
          });
        }

        // Platform administrators do not need ordinary tenant membership.
        const platformAdmin = await db.platformAdministrator.findFirst({
          where: {
            userId: req.user.id,
            status: "ACTIVE",
          },
        });

        if (platformAdmin) {
          const platformRole = await db.userRole.findFirst({
            where: {
              userId: req.user.id,
              organizationId: null,
              workspaceId: null,
              role: {
                name: "platform_admin",
                permissions: {
                  some: {
                    permission: { name: "platform:manage" },
                  },
                },
              },
            },
            include: { role: true },
          });

          if (platformRole && permissionName === "platform:manage") {
            req.organizationId = organizationId;
            req.workspaceId = workspaceId;
            req.permission = permissionName;
            req.role = platformRole.role;
            req.isPlatformAdmin = true;
            return next();
          }
        }

        // Ordinary users must belong to the requested organisation.
        const organizationMembership = await db.organizationMember.findFirst({
          where: {
            userId: req.user.id,
            organizationId,
          },
        });

        if (!organizationMembership) {
          return res.status(403).json({
            success: false,
            message: "You do not belong to this organisation.",
          });
        }

        // Ordinary users must also belong to the requested workspace.
        const workspaceMembership = await db.workspaceMember.findFirst({
          where: {
            userId: req.user.id,
            workspaceId,
          },
        });

        if (!workspaceMembership) {
          return res.status(403).json({
            success: false,
            message: "You do not belong to this workspace.",
          });
        }

        const userRole = await db.userRole.findFirst({
          where: {
            userId: req.user.id,
            OR: [
              { organizationId, workspaceId: null },
              { organizationId, workspaceId },
              { organizationId: null, workspaceId },
            ],
            role: {
              permissions: {
                some: {
                  permission: { name: permissionName },
                },
              },
            },
          },
          include: { role: true },
        });

        if (!userRole) {
          return res.status(403).json({
            success: false,
            message: "You do not have permission to perform this action.",
            requiredPermission: permissionName,
          });
        }

        req.organizationId = organizationId;
        req.workspaceId = workspaceId;
        req.permission = permissionName;
        req.role = userRole.role;

        return next();
      } catch (error) {
        console.error("Authorization error:", error);

        return res.status(500).json({
          success: false,
          message: "An unexpected error occurred during authorization.",
        });
      }
    };
  };
}

export const requirePermission = createRequirePermission();
