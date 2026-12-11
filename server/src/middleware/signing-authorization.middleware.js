import { prisma } from "../lib/prisma.js";

export function createRequireSigningPermission(
  permissionName,
  { organizationAdminOnly = false } = {},
  db = prisma
) {
  if (!permissionName || typeof permissionName !== "string") {
    throw new Error("A signing permission name is required.");
  }

  return async function requireSigningPermission(req, res, next) {
    try {
      const userId = req.user?.id ?? req.user?.userId;
      const organizationId = req.headers["x-organization-id"];
      const workspaceId = req.headers["x-workspace-id"] || null;

      if (!userId) {
        return res.status(401).json({ error: "Authentication required." });
      }

      if (!organizationId) {
        return res.status(400).json({ error: "Organization context is required." });
      }

      const organization = await db.organization.findFirst({
        where: { id: organizationId, isActive: true },
        select: { id: true },
      });

      if (!organization) {
        return res.status(403).json({ error: "Organization access denied." });
      }

      const membership = await db.organizationMember.findFirst({
        where: { userId, organizationId },
        select: { id: true },
      });

      if (!membership) {
        return res.status(403).json({ error: "Organization membership required." });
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
          return res.status(403).json({ error: "Workspace access denied." });
        }

        const workspaceMembership = await db.workspaceMember.findFirst({
          where: { userId, workspaceId },
          select: { id: true },
        });

        if (!workspaceMembership) {
          return res.status(403).json({ error: "Workspace membership required." });
        }
      }

      const assignments = await db.userRole.findMany({
        where: {
          userId,
          organizationId,
          OR: [
            { workspaceId: null },
            ...(workspaceId ? [{ workspaceId }] : []),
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

      const authorised = assignments.some((assignment) => {
        const hasPermission = assignment.role?.permissions?.some(
          (entry) => entry.permission?.name === permissionName
        );

        if (!hasPermission) return false;

        if (!organizationAdminOnly) return true;

        return (
          assignment.workspaceId === null &&
          assignment.isOrganizationAdmin === true &&
          assignment.role?.name === "Organization Admin"
        );
      });

      if (!authorised) {
        return res.status(403).json({ error: "Signing permission denied." });
      }

      req.organizationId = organizationId;
      req.workspaceId = workspaceId;

      return next();
    } catch (error) {
      return next(error);
    }
  };
}
