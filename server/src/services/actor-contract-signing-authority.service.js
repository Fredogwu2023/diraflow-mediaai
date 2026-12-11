
import { prisma } from "../lib/prisma.js";

function authorityError(message, statusCode = 403) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

async function assertActorEligibilityInTransaction({
  actor,
  businessOwnerUserId,
  organizationId,
  workspaceId,
  signerUserId,
  tx,
}) {
  if (
    !actor ||
    !workspaceId ||
    !actor.isActive ||
    actor.organizationId !== organizationId ||
    actor.workspaceId !== workspaceId
  ) {
    throw authorityError(
      "This signing envelope is not linked to an active Actor in its organisation and workspace.",
    );
  }

  const user = await tx.user.findFirst({
    where: {
      id: signerUserId,
      isActive: true,
      organizationMemberships: {
        some: { organizationId },
      },
      workspaceMemberships: {
        some: { workspaceId },
      },
    },
    select: { id: true },
  });

  if (!user) {
    throw authorityError(
      "The signer is not an active member of this organisation and workspace.",
    );
  }

  const assignments = await tx.userRole.findMany({
    where: {
      userId: signerUserId,
      organizationId,
      OR: [
        { workspaceId: null },
        { workspaceId },
      ],
      role: {
        name: {
          in: ["Organization Admin", "Organization Manager"],
        },
        permissions: {
          some: {
            permission: {
              name: "actors.contracts.sign",
            },
          },
        },
      },
    },
    select: {
      workspaceId: true,
      isOrganizationAdmin: true,
      role: {
        select: { name: true },
      },
    },
  });

  const isAdmin = assignments.some(
    (assignment) =>
      assignment.role.name === "Organization Admin" &&
      assignment.workspaceId === null &&
      assignment.isOrganizationAdmin === true,
  );

  const isManager = assignments.some(
    (assignment) =>
      assignment.role.name === "Organization Manager",
  );

  if (!isAdmin && !isManager) {
    throw authorityError(
      "The signer does not have the required Actor contract signing permission.",
    );
  }

  if (
    isAdmin &&
    businessOwnerUserId === signerUserId
  ) {
    return {
      authorised: true,
      authorityType: "OWNER_ADMIN",
      actorId: actor.id,
      signerUserId,
      delegationId: null,
    };
  }

  if (
    !isAdmin &&
    isManager &&
    actor.responsibleManagerId !== signerUserId
  ) {
    throw authorityError(
      "The Manager is no longer responsible for this Actor.",
    );
  }

  const now = new Date();

  const delegation = await tx.actorSigningDelegation.findFirst({
    where: {
      organizationId,
      workspaceId,
      actorId: actor.id,
      signerUserId,
      status: "ACTIVE",
      effectiveFrom: { lte: now },
      OR: [
        { expiresAt: null },
        { expiresAt: { gt: now } },
      ],
    },
    select: {
      id: true,
      grantedByUserId: true,
      reason: true,
    },
  });

  if (!delegation) {
    throw authorityError(
      "The signer has no active Actor-specific signing delegation.",
    );
  }

  return {
    authorised: true,
    authorityType: "DELEGATED",
    actorId: actor.id,
    signerUserId,
    delegationId: delegation.id,
    grantedByUserId: delegation.grantedByUserId,
  };
}

export async function assertActorContractSignerEligibilityInTransaction({
  actorId,
  organizationId,
  workspaceId,
  signerUserId,
  tx,
}) {
  if (!actorId || !organizationId || !workspaceId || !signerUserId) {
    throw authorityError(
      "Actor, organisation, workspace and signer are required.",
      400,
    );
  }

  const actor = await tx.actor.findFirst({
    where: {
      id: actorId,
      organizationId,
      workspaceId,
      isActive: true,
    },
    include: {
      organization: {
        select: { businessOwnerUserId: true },
      },
    },
  });

  if (!actor) {
    throw authorityError(
      "This signing envelope is not linked to an active Actor in its organisation and workspace.",
    );
  }

  return assertActorEligibilityInTransaction({
    actor,
    businessOwnerUserId: actor.organization.businessOwnerUserId,
    organizationId,
    workspaceId,
    signerUserId,
    tx,
  });
}

export async function assertActorContractSignerEligibility({
  actorId,
  organizationId,
  workspaceId,
  signerUserId,
  prismaClient = prisma,
}) {
  return prismaClient.$transaction(
    (tx) =>
      assertActorContractSignerEligibilityInTransaction({
        actorId,
        organizationId,
        workspaceId,
        signerUserId,
        tx,
      }),
    { isolationLevel: "Serializable" },
  );
}

export async function assertActorContractSigningAuthorityInTransaction({
  envelopeId,
  participantId,
  signerUserId,
  tx,
}) {
  if (!envelopeId || !participantId || !signerUserId) {
    throw authorityError(
      "Signing envelope, participant and authenticated signer are required.",
      400,
    );
  }

  const participant = await tx.signingParticipant.findFirst({
    where: {
      id: participantId,
      envelopeId,
    },
    include: {
      envelope: {
        include: {
          actor: true,
          organization: {
            select: { businessOwnerUserId: true },
          },
        },
      },
    },
  });

  if (!participant || participant.userId !== signerUserId) {
    throw authorityError(
      "The signing participant does not belong to the authenticated signer.",
    );
  }

  if (participant.status !== "IDENTITY_VERIFIED") {
    throw authorityError(
      "The signer's identity must be verified before signing.",
    );
  }

  const envelope = participant.envelope;

  const result = await assertActorEligibilityInTransaction({
    actor: envelope?.actor,
    businessOwnerUserId: envelope?.organization?.businessOwnerUserId,
    organizationId: envelope?.organizationId,
    workspaceId: envelope?.workspaceId,
    signerUserId,
    tx,
  });

  return {
    ...result,
    envelopeId: envelope.id,
  };
}

export async function assertActorContractSigningAuthority({
  envelopeId,
  participantId,
  signerUserId,
  prismaClient = prisma,
}) {
  return prismaClient.$transaction(
    (tx) =>
      assertActorContractSigningAuthorityInTransaction({
        envelopeId,
        participantId,
        signerUserId,
        tx,
      }),
    { isolationLevel: "Serializable" },
  );
}
