import { prisma } from "../lib/prisma.js";

export function createRequireProductionApprovalAuthority(db) {
  return async function requireProductionApprovalAuthority(req, res, next) {
    try {
      const organizationId = req.organizationId;
      const workspaceId = req.workspaceId;
      const userId = req.user?.id ?? req.user?.userId ?? req.userId;

      if (!organizationId || !workspaceId || !userId) {
        return res.status(403).json({
          error: "Authenticated user and validated workspace context are required.",
        });
      }

      const organization = await db.organization.findFirst({
        where: { id: organizationId, isActive: true },
        select: { businessOwnerUserId: true },
      });

      if (!organization) {
        return res.status(403).json({ error: "Active organisation required." });
      }

      const assignments = await db.userRole.findMany({
        where: {
          userId,
          OR: [
            { organizationId, workspaceId: null },
            { organizationId, workspaceId },
          ],
          role: {
            permissions: {
              some: {
                permission: { name: "production.approve" },
              },
            },
          },
        },
        include: { role: { select: { name: true } } },
      });

      const permittedRole = assignments.some(({ role }) =>
        ["Approver", "Organization Manager", "Social Media Manager"].includes(role?.name)
      );

      const ownerAdmin = assignments.some((assignment) =>
        assignment.role?.name === "Organization Admin" &&
        assignment.isOrganizationAdmin === true &&
        organization.businessOwnerUserId === userId
      );

      if (!permittedRole && !ownerAdmin) {
        return res.status(403).json({
          error: "You are not authorised to approve production for this organisation.",
        });
      }

      return next();
    } catch (error) {
      const status = Number.isInteger(error.statusCode) ? error.statusCode : 500;
      if (status >= 500) {
        console.error("Production approval authorization error:", error);
      }
      return res.status(status).json({
        error: status >= 500 ? "Production approval authorization failed." : error.message,
      });
    }
  };
}
export const requireProductionApprovalAuthority =
  createRequireProductionApprovalAuthority(prisma);