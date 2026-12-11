import { prisma } from "../lib/prisma.js";

function delegationError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function requiredText(value, field, maxLength = 2000) {
  if (typeof value !== "string" || !value.trim()) {
    throw delegationError(`${field} is required.`);
  }

  const result = value.trim();

  if (result.length > maxLength) {
    throw delegationError(`${field} must not exceed ${maxLength} characters.`);
  }

  return result;
}

async function requireOrganizationAdmin(tx, organizationId, actingUserId) {
  const admin = await tx.userRole.findFirst({
    where: {
      userId: actingUserId,
      organizationId,
      workspaceId: null,
      isOrganizationAdmin: true,
      role: { name: "Organization Admin" },
      user: { isActive: true },
    },
    select: { id: true },
  });

  if (!admin) {
    throw delegationError(
      "Only the active Organization Admin can grant or revoke Actor signing authority.",
      403,
    );
  }
}

async function requireActor(tx, organizationId, workspaceId, actorId) {
  const actor = await tx.actor.findFirst({
    where: {
      id: actorId,
      organizationId,
      workspaceId,
      isActive: true,
    },
    select: {
      id: true,
      responsibleManagerId: true,
    },
  });

  if (!actor) {
    throw delegationError(
      "Active Actor was not found in this organisation and workspace.",
      404,
    );
  }

  return actor;
}

async function requireEligibleSigner(
  tx,
  { organizationId, workspaceId, actor, signerUserId },
) {
  const signer = await tx.user.findFirst({
    where: {
      id: signerUserId,
      isActive: true,
      organizationMemberships: {
        some: { organizationId },
      },
      workspaceMemberships: {
        some: { workspaceId },
      },
      userRoles: {
        some: {
          organizationId,
          OR: [
            { workspaceId: null },
            { workspaceId },
          ],
          role: {
            name: {
              in: ["Organization Manager", "Organization Admin"],
            },
          },
        },
      },
    },
    select: {
      id: true,
      userRoles: {
        where: {
          organizationId,
          OR: [
            { workspaceId: null },
            { workspaceId },
          ],
          role: {
            name: {
              in: ["Organization Manager", "Organization Admin"],
            },
          },
        },
        select: {
          role: { select: { name: true } },
          isOrganizationAdmin: true,
          workspaceId: true,
        },
      },
    },
  });

  if (!signer) {
    throw delegationError(
      "The signer must be an active organisation and workspace member with an eligible role.",
      403,
    );
  }

  const isManager = signer.userRoles.some(
    (assignment) => assignment.role.name === "Organization Manager",
  );

  const isAdmin = signer.userRoles.some(
    (assignment) =>
      assignment.role.name === "Organization Admin" &&
      assignment.workspaceId === null &&
      assignment.isOrganizationAdmin === true,
  );

  if (!isManager && !isAdmin) {
    throw delegationError(
      "Only an eligible Organization Manager or Organization Admin can receive signing delegation.",
      403,
    );
  }

  if (isManager && actor.responsibleManagerId !== signerUserId) {
    throw delegationError(
      "A Manager can receive signing authority only for an Actor assigned to that Manager.",
      403,
    );
  }

  return signer;
}

export async function grantActorSigningDelegation({
  organizationId,
  workspaceId,
  actorId,
  actingUserId,
  signerUserId,
  reason,
  expiresAt = null,
  ipAddress = null,
  userAgent = null,
  prismaClient = prisma,
}) {
  if (!organizationId || !workspaceId || !actorId || !actingUserId) {
    throw delegationError(
      "Organisation, workspace, Actor and acting user are required.",
    );
  }

  if (typeof signerUserId !== "string" || !signerUserId.trim()) {
    throw delegationError("A valid signer user is required.");
  }

  const cleanReason = requiredText(reason, "Delegation reason");
  const signerId = signerUserId.trim();

  let expiry = null;

  if (expiresAt !== null && expiresAt !== undefined) {
    expiry = new Date(expiresAt);

    if (Number.isNaN(expiry.getTime()) || expiry <= new Date()) {
      throw delegationError("Delegation expiry must be a valid future date.");
    }
  }

  return prismaClient.$transaction(async (tx) => {
    await requireOrganizationAdmin(tx, organizationId, actingUserId);

    const actor = await requireActor(
      tx,
      organizationId,
      workspaceId,
      actorId,
    );

    if (signerId === actingUserId) {
      const organization = await tx.organization.findFirst({
        where: { id: organizationId },
        select: { businessOwnerUserId: true },
      });

      if (organization?.businessOwnerUserId !== actingUserId) {
        throw delegationError(
          "An Admin who is not the registered Owner/MD cannot grant signing authority to themselves.",
          403,
        );
      }

      throw delegationError(
        "The registered Owner/MD Admin already has direct signing authority and does not need a delegation.",
      );
    }

    await requireEligibleSigner(tx, {
      organizationId,
      workspaceId,
      actor,
      signerUserId: signerId,
    });

    const now = new Date();

    const existing = await tx.actorSigningDelegation.findFirst({
      where: {
        organizationId,
        workspaceId,
        actorId,
        signerUserId: signerId,
        status: "ACTIVE",
        effectiveFrom: { lte: now },
        OR: [
          { expiresAt: null },
          { expiresAt: { gt: now } },
        ],
      },
      select: { id: true },
    });

    if (existing) {
      throw delegationError(
        "This signer already has an active delegation for this Actor.",
        409,
      );
    }

    const delegation = await tx.actorSigningDelegation.create({
      data: {
        organizationId,
        workspaceId,
        actorId,
        signerUserId: signerId,
        grantedByUserId: actingUserId,
        reason: cleanReason,
        expiresAt: expiry,
      },
    });

    await tx.auditLog.create({
      data: {
        organizationId,
        workspaceId,
        userId: actingUserId,
        action: "ACTOR_SIGNING_DELEGATION_GRANTED",
        resource: "ActorSigningDelegation",
        resourceId: delegation.id,
        metadata: {
          actorId,
          signerUserId: signerId,
          reason: cleanReason,
          expiresAt: expiry?.toISOString() ?? null,
        },
        ipAddress,
        userAgent,
      },
    });

    return delegation;
  }, { isolationLevel: "Serializable" });
}

export async function revokeActorSigningDelegation({
  organizationId,
  workspaceId,
  actorId,
  delegationId,
  actingUserId,
  reason,
  ipAddress = null,
  userAgent = null,
  prismaClient = prisma,
}) {
  if (
    !organizationId ||
    !workspaceId ||
    !actorId ||
    !delegationId ||
    !actingUserId
  ) {
    throw delegationError(
      "Organisation, workspace, Actor, delegation and acting user are required.",
    );
  }

  const revocationReason = requiredText(reason, "Revocation reason");

  return prismaClient.$transaction(async (tx) => {
    await requireOrganizationAdmin(tx, organizationId, actingUserId);

    const existing = await tx.actorSigningDelegation.findFirst({
      where: {
        id: delegationId,
        organizationId,
        workspaceId,
        actorId,
        status: "ACTIVE",
      },
    });

    if (!existing) {
      throw delegationError(
        "Active signing delegation was not found in this organisation and workspace.",
        404,
      );
    }

    const revokedAt = new Date();

    const result = await tx.actorSigningDelegation.updateMany({
      where: {
        id: delegationId,
        organizationId,
        workspaceId,
        actorId,
        status: "ACTIVE",
      },
      data: {
        status: "REVOKED",
        revokedAt,
        revokedByUserId: actingUserId,
        revocationReason,
      },
    });

    if (result.count !== 1) {
      throw delegationError(
        "The delegation changed before it could be revoked. Reload and try again.",
        409,
      );
    }

    await tx.auditLog.create({
      data: {
        organizationId,
        workspaceId,
        userId: actingUserId,
        action: "ACTOR_SIGNING_DELEGATION_REVOKED",
        resource: "ActorSigningDelegation",
        resourceId: delegationId,
        metadata: {
          actorId,
          signerUserId: existing.signerUserId,
          originalReason: existing.reason,
          revocationReason,
        },
        ipAddress,
        userAgent,
      },
    });

    return {
      id: delegationId,
      status: "REVOKED",
      revokedAt,
      revokedByUserId: actingUserId,
      revocationReason,
    };
  }, { isolationLevel: "Serializable" });
}

export async function listActorSigningDelegations({
  organizationId,
  workspaceId,
  actorId,
  actingUserId,
  includeInactive = false,
  prismaClient = prisma,
}) {
  if (!organizationId || !workspaceId || !actorId || !actingUserId) {
    throw delegationError(
      "Organisation, workspace, Actor and acting user are required.",
    );
  }

  return prismaClient.$transaction(async (tx) => {
    await requireOrganizationAdmin(tx, organizationId, actingUserId);

    const now = new Date();

    return tx.actorSigningDelegation.findMany({
      where: {
        organizationId,
        workspaceId,
        actorId,
        ...(includeInactive ? {} : {
          status: "ACTIVE",
          effectiveFrom: { lte: now },
          OR: [
            { expiresAt: null },
            { expiresAt: { gt: now } },
          ],
        }),
      },
      include: {
        signer: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
        grantedBy: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
        revokedBy: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
      },
      orderBy: { createdAt: "desc" },
    });
  }, { isolationLevel: "Serializable" });
}