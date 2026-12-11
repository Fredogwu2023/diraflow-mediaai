import { prisma } from "../lib/prisma.js";
import { createAuditLog } from "./audit.service.js";

function roleError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function validateIds({ organizationId, actingUserId, targetUserId }) {
  if (!organizationId || !actingUserId || !targetUserId) {
    throw roleError("Organisation, acting user and target user are required.");
  }

  if (actingUserId === targetUserId) {
    throw roleError("An administrator cannot change their own organisation role.");
  }
}

async function requireOrganizationAdmin(tx, organizationId, actingUserId) {
  const adminAssignment = await tx.userRole.findFirst({
    where: {
      userId: actingUserId,
      organizationId,
      workspaceId: null,
      isOrganizationAdmin: true,
      role: { name: "Organization Admin" },
    },
    select: { id: true },
  });

  if (!adminAssignment) {
    throw roleError(
      "Only the Organization Admin can manage organisation role assignments.",
      403,
    );
  }
}

async function requireActiveOrganizationMember(tx, organizationId, targetUserId) {
  const membership = await tx.organizationMember.findFirst({
    where: {
      organizationId,
      userId: targetUserId,
      user: { isActive: true },
      organization: { isActive: true },
    },
    select: { id: true },
  });

  if (!membership) {
    throw roleError(
      "The target user must be an active member of this organisation.",
      404,
    );
  }
}

function rejectProtectedRole(roleName) {
  if (roleName === "Organization Admin" || roleName === "platform_admin") {
    throw roleError("This role cannot be assigned or revoked through delegation.");
  }
}

export async function assignOrganizationRole({
  organizationId,
  actingUserId,
  targetUserId,
  roleName,
  ipAddress = null,
  userAgent = null,
  prismaClient = prisma,
}) {
  validateIds({ organizationId, actingUserId, targetUserId });

  if (typeof roleName !== "string" || !roleName.trim()) {
    throw roleError("A valid role name is required.");
  }

  const normalizedRoleName = roleName.trim();
  rejectProtectedRole(normalizedRoleName);

  return prismaClient.$transaction(async (tx) => {
    await requireOrganizationAdmin(tx, organizationId, actingUserId);
    await requireActiveOrganizationMember(tx, organizationId, targetUserId);

    const role = await tx.role.findUnique({
      where: { name: normalizedRoleName },
      select: { id: true, name: true },
    });

    if (!role) {
      throw roleError("The requested role does not exist.", 404);
    }

    const existing = await tx.userRole.findFirst({
      where: {
        userId: targetUserId,
        roleId: role.id,
        organizationId,
        workspaceId: null,
      },
    });

    if (existing) {
      return { assignment: existing, alreadyAssigned: true };
    }

    const assignment = await tx.userRole.create({
      data: {
        userId: targetUserId,
        roleId: role.id,
        organizationId,
        workspaceId: null,
      },
    });

    await createAuditLog({
      organizationId,
      userId: actingUserId,
      action: "ORGANIZATION_ROLE_ASSIGNED",
      resource: "UserRole",
      resourceId: assignment.id,
      metadata: {
        targetUserId,
        roleId: role.id,
        roleName: role.name,
        scope: "ORGANIZATION",
      },
      ipAddress,
      userAgent,
      prismaClient: tx,
    });

    return { assignment, alreadyAssigned: false };
  }, { isolationLevel: "Serializable" });
}

export async function revokeOrganizationRole({
  organizationId,
  actingUserId,
  targetUserId,
  roleName,
  ipAddress = null,
  userAgent = null,
  prismaClient = prisma,
}) {
  validateIds({ organizationId, actingUserId, targetUserId });

  if (typeof roleName !== "string" || !roleName.trim()) {
    throw roleError("A valid role name is required.");
  }

  const normalizedRoleName = roleName.trim();
  rejectProtectedRole(normalizedRoleName);

  return prismaClient.$transaction(async (tx) => {
    await requireOrganizationAdmin(tx, organizationId, actingUserId);

    const role = await tx.role.findUnique({
      where: { name: normalizedRoleName },
      select: { id: true, name: true },
    });

    if (!role) {
      throw roleError("The requested role does not exist.", 404);
    }

    const assignment = await tx.userRole.findFirst({
      where: {
        userId: targetUserId,
        roleId: role.id,
        organizationId,
        workspaceId: null,
      },
    });

    if (!assignment) {
      throw roleError("The requested organisation role assignment was not found.", 404);
    }

    await tx.userRole.delete({
      where: { id: assignment.id },
    });

    await createAuditLog({
      organizationId,
      userId: actingUserId,
      action: "ORGANIZATION_ROLE_REVOKED",
      resource: "UserRole",
      resourceId: assignment.id,
      metadata: {
        targetUserId,
        roleId: role.id,
        roleName: role.name,
        scope: "ORGANIZATION",
      },
      ipAddress,
      userAgent,
      prismaClient: tx,
    });

    return { revoked: true, assignmentId: assignment.id };
  }, { isolationLevel: "Serializable" });
}
