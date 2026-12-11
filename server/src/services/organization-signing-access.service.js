import { prisma } from "../lib/prisma.js";
import { createAuditLog } from "./audit.service.js";

function accessError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function validateContext({ organizationId, userId }) {
  if (!organizationId || !userId) {
    throw accessError("Organisation and user are required.");
  }
}

async function requireActiveOrganization(tx, organizationId) {
  const organization = await tx.organization.findFirst({
    where: { id: organizationId, isActive: true },
    select: { id: true, businessOwnerUserId: true },
  });

  if (!organization) {
    throw accessError("Active organisation not found.", 404);
  }

  return organization;
}

async function requireActiveMember(tx, organizationId, userId) {
  const membership = await tx.organizationMember.findFirst({
    where: {
      organizationId,
      userId,
      user: { isActive: true },
      organization: { isActive: true },
    },
    select: { id: true },
  });

  if (!membership) {
    throw accessError(
      "The user must be an active member of this organisation.",
      404,
    );
  }
}

async function isOrganizationAdmin(tx, organizationId, userId) {
  const assignment = await tx.userRole.findFirst({
    where: {
      userId,
      organizationId,
      workspaceId: null,
      isOrganizationAdmin: true,
      role: { name: "Organization Admin" },
    },
    select: { id: true },
  });

  return Boolean(assignment);
}

async function requireGrantManager(tx, organizationId, actingUserId) {
  const organization = await requireActiveOrganization(tx, organizationId);

  const isOwner = organization.businessOwnerUserId === actingUserId;
  const isAdmin = await isOrganizationAdmin(
    tx,
    organizationId,
    actingUserId,
  );

  if (!isOwner && !isAdmin) {
    throw accessError(
      "Only the organisation owner or an Organisation Admin can manage signing access.",
      403,
    );
  }

  return { organization, isOwner, isAdmin };
}

export async function hasOrganizationSigningAccess({
  organizationId,
  userId,
  prismaClient = prisma,
}) {
  validateContext({ organizationId, userId });

  const organization = await prismaClient.organization.findFirst({
    where: { id: organizationId, isActive: true },
    select: { id: true, businessOwnerUserId: true },
  });

  if (!organization) return false;

  if (organization.businessOwnerUserId === userId) {
    return true;
  }

  const membership = await prismaClient.organizationMember.findFirst({
    where: {
      organizationId,
      userId,
      user: { isActive: true },
    },
    select: { id: true },
  });

  if (!membership) return false;

  const grant = await prismaClient.organizationSigningAccess.findFirst({
    where: {
      organizationId,
      userId,
      revokedAt: null,
    },
    select: { id: true },
  });

  return Boolean(grant);
}

export async function listOrganizationSigningAccess({
  organizationId,
  actingUserId,
  prismaClient = prisma,
}) {
  validateContext({ organizationId, userId: actingUserId });

  return prismaClient.$transaction(async (tx) => {
    await requireGrantManager(tx, organizationId, actingUserId);

    const [members, grants] = await Promise.all([
      tx.organizationMember.findMany({
        where: {
          organizationId,
          user: { isActive: true },
        },
        select: {
          user: {
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
            },
          },
        },
        orderBy: {
          user: { firstName: "asc" },
        },
      }),
      tx.organizationSigningAccess.findMany({
        where: {
          organizationId,
          revokedAt: null,
        },
        select: {
          userId: true,
          grantedAt: true,
          grantedBy: {
            select: {
              firstName: true,
              lastName: true,
              email: true,
            },
          },
        },
      }),
    ]);

    const grantsByUserId = new Map(
      grants.map((grant) => [grant.userId, grant]),
    );

    const organization = await tx.organization.findFirst({
      where: { id: organizationId, isActive: true },
      select: { businessOwnerUserId: true },
    });

    return {
      members: members.map(({ user }) => {
        const grant = grantsByUserId.get(user.id);
        const isOwner = user.id === organization?.businessOwnerUserId;

        return {
          ...user,
          isOwner,
          hasAccess: isOwner || Boolean(grant),
          accessGrantedAt: grant?.grantedAt ?? null,
          grantedBy: grant?.grantedBy ?? null,
          automaticAccess: isOwner,
        };
      }),
    };
  });
}
export async function grantOrganizationSigningAccess({
  organizationId,
  actingUserId,
  targetUserId,
  ipAddress = null,
  userAgent = null,
  prismaClient = prisma,
}) {
  validateContext({ organizationId, userId: actingUserId });

  if (!targetUserId) {
    throw accessError("The target user is required.");
  }

  return prismaClient.$transaction(async (tx) => {
    const { organization } = await requireGrantManager(
      tx,
      organizationId,
      actingUserId,
    );

    await requireActiveMember(tx, organizationId, targetUserId);

    if (organization.businessOwnerUserId === targetUserId) {
      return { granted: true, automatic: true, alreadyGranted: true };
    }

    const existing = await tx.organizationSigningAccess.findUnique({
      where: {
        organizationId_userId: { organizationId, userId: targetUserId },
      },
    });

    if (existing && !existing.revokedAt) {
      return {
        granted: true,
        automatic: false,
        alreadyGranted: true,
        grant: existing,
      };
    }

    const now = new Date();
    const grant = existing
      ? await tx.organizationSigningAccess.update({
          where: { id: existing.id },
          data: {
            grantedById: actingUserId,
            revokedById: null,
            grantedAt: now,
            revokedAt: null,
          },
        })
      : await tx.organizationSigningAccess.create({
          data: {
            organizationId,
            userId: targetUserId,
            grantedById: actingUserId,
          },
        });

    await createAuditLog({
      organizationId,
      userId: actingUserId,
      action: "ORGANIZATION_SIGNING_ACCESS_GRANTED",
      resource: "OrganizationSigningAccess",
      resourceId: grant.id,
      metadata: {
        targetUserId,
        scope: "ORGANIZATION",
      },
      ipAddress,
      userAgent,
      prismaClient: tx,
    });

    return {
      granted: true,
      automatic: false,
      alreadyGranted: false,
      grant,
    };
  }, { isolationLevel: "Serializable" });
}

export async function revokeOrganizationSigningAccess({
  organizationId,
  actingUserId,
  targetUserId,
  ipAddress = null,
  userAgent = null,
  prismaClient = prisma,
}) {
  validateContext({ organizationId, userId: actingUserId });

  if (!targetUserId) {
    throw accessError("The target user is required.");
  }

  return prismaClient.$transaction(async (tx) => {
    const { organization } = await requireGrantManager(
      tx,
      organizationId,
      actingUserId,
    );

    if (organization.businessOwnerUserId === targetUserId) {
      throw accessError(
        "The registered organisation owner has automatic signing access and it cannot be revoked here.",
        400,
      );
    }

    const grant = await tx.organizationSigningAccess.findUnique({
      where: {
        organizationId_userId: { organizationId, userId: targetUserId },
      },
    });

    if (!grant || grant.revokedAt) {
      return { revoked: false, alreadyRevoked: true };
    }

    const revoked = await tx.organizationSigningAccess.update({
      where: { id: grant.id },
      data: {
        revokedAt: new Date(),
        revokedById: actingUserId,
      },
    });

    await createAuditLog({
      organizationId,
      userId: actingUserId,
      action: "ORGANIZATION_SIGNING_ACCESS_REVOKED",
      resource: "OrganizationSigningAccess",
      resourceId: revoked.id,
      metadata: {
        targetUserId,
        scope: "ORGANIZATION",
      },
      ipAddress,
      userAgent,
      prismaClient: tx,
    });

    return { revoked: true, grant: revoked };
  }, { isolationLevel: "Serializable" });
}