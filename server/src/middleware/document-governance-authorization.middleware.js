import { prisma } from "../lib/prisma.js";

const GOVERNANCE_PERMISSION_PREFIX = "documents.governance.";

export function createRequireDocumentGovernancePermission(
  permissionName,
  db = prisma
) {
  if (
    typeof permissionName !== "string" ||
    !permissionName.startsWith(GOVERNANCE_PERMISSION_PREFIX)
  ) {
    throw new Error("A document governance permission is required.");
  }

  return async function requireDocumentGovernancePermission(req, res, next) {
    try {
      const userId = req.user?.id ?? req.user?.userId;
      const organizationId = req.headers["x-organization-id"];
      const workspaceId = req.headers["x-workspace-id"];

      if (!userId) {
        return res.status(401).json({
          error: "Authentication required.",
        });
      }

      if (!organizationId || !workspaceId) {
        return res.status(400).json({
          error: "Organisation and workspace context are required.",
        });
      }

      const organization = await db.organization.findFirst({
        where: {
          id: organizationId,
          isActive: true,
        },
        select: { id: true },
      });

      if (!organization) {
        return res.status(403).json({
          error: "Organisation access denied.",
        });
      }

      const membership = await db.organizationMember.findFirst({
        where: {
          userId,
          organizationId,
        },
        select: { id: true },
      });

      if (!membership) {
        return res.status(403).json({
          error: "Organisation membership required.",
        });
      }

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
        where: {
          userId,
          workspaceId,
        },
        select: { id: true },
      });

      if (!workspaceMembership) {
        return res.status(403).json({
          error: "Workspace membership required.",
        });
      }

      const assignments = await db.userRole.findMany({
        where: {
          userId,
          organizationId,
          OR: [
            { workspaceId: null },
            { workspaceId },
          ],
        },
        include: {
          role: {
            include: {
              permissions: {
                include: { permission: true },
              },
            },
          },
        },
      });

      const authorised = assignments.some((assignment) =>
        assignment.role?.permissions?.some(
          (entry) => entry.permission?.name === permissionName
        )
      );

      if (!authorised) {
        return res.status(403).json({
          error: "Document governance permission denied.",
        });
      }

      req.organizationId = organizationId;
      req.workspaceId = workspaceId;

      return next();
    } catch (error) {
      return next(error);
    }
  };
}