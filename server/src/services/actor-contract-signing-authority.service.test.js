import test from "node:test";
import assert from "node:assert/strict";
import {
  assertActorContractSigningAuthority,
  assertActorContractSignerEligibility,
} from "./actor-contract-signing-authority.service.js";

function makePrisma({
  participant,
  user = { id: "signer-1" },
  assignments = [],
  delegation = null,
  actor = {
    id: "actor-1",
    organizationId: "org-1",
    workspaceId: "workspace-1",
    isActive: true,
    responsibleManagerId: "signer-1",
    organization: { businessOwnerUserId: "owner-1" },
  },
} = {}) {
  const calls = {};

  const tx = {
    actor: {
      findFirst: async (args) => {
        calls.actorQuery = args;
        return actor;
      },
    },
    signingParticipant: {
      findFirst: async (args) => {
        calls.participantQuery = args;
        return participant;
      },
    },
    user: {
      findFirst: async (args) => {
        calls.userQuery = args;
        return user;
      },
    },
    userRole: {
      findMany: async (args) => {
        calls.roleQuery = args;
        return assignments;
      },
    },
    actorSigningDelegation: {
      findFirst: async (args) => {
        calls.delegationQuery = args;
        return delegation;
      },
    },
  };

  const prismaClient = {
    $transaction: async (callback, options) => {
      calls.transactionOptions = options;
      return callback(tx);
    },
  };

  return { prismaClient, calls };
}

function makeParticipant({
  signerUserId = "signer-1",
  status = "IDENTITY_VERIFIED",
  actorId = "actor-1",
  actorOrganizationId = "org-1",
  actorWorkspaceId = "workspace-1",
  actorActive = true,
  responsibleManagerId = "signer-1",
  envelopeOrganizationId = "org-1",
  envelopeWorkspaceId = "workspace-1",
  businessOwnerUserId = "owner-1",
} = {}) {
  const actor = actorId
    ? {
        id: actorId,
        organizationId: actorOrganizationId,
        workspaceId: actorWorkspaceId,
        isActive: actorActive,
        responsibleManagerId,
      }
    : null;

  return {
    id: "participant-1",
    envelopeId: "envelope-1",
    userId: signerUserId,
    status,
    envelope: {
      id: "envelope-1",
      actorId,
      organizationId: envelopeOrganizationId,
      workspaceId: envelopeWorkspaceId,
      actor,
      organization: { businessOwnerUserId },
    },
  };
}

const adminAssignment = {
  workspaceId: null,
  isOrganizationAdmin: true,
  role: { name: "Organization Admin" },
};

const managerAssignment = {
  workspaceId: "workspace-1",
  isOrganizationAdmin: false,
  role: { name: "Organization Manager" },
};

const activeDelegation = {
  id: "delegation-1",
  grantedByUserId: "admin-1",
  reason: "Actor-specific signing authority granted.",
};

const input = {
  envelopeId: "envelope-1",
  participantId: "participant-1",
  signerUserId: "signer-1",
};

test("registered Owner/MD who is also Admin can sign without delegation", async () => {
  const { prismaClient, calls } = makePrisma({
    participant: makeParticipant({
      businessOwnerUserId: "signer-1",
    }),
    assignments: [adminAssignment],
  });

  const result = await assertActorContractSigningAuthority({
    ...input,
    prismaClient,
  });

  assert.equal(result.authorised, true);
  assert.equal(result.authorityType, "OWNER_ADMIN");
  assert.equal(result.delegationId, null);
  assert.equal(calls.delegationQuery, undefined);
});

test("non-owner Admin cannot sign without Actor-specific delegation", async () => {
  const { prismaClient } = makePrisma({
    participant: makeParticipant(),
    assignments: [adminAssignment],
  });

  await assert.rejects(
    assertActorContractSigningAuthority({ ...input, prismaClient }),
    {
      message: "The signer has no active Actor-specific signing delegation.",
      statusCode: 403,
    },
  );
});

test("non-owner Admin can sign with active Actor-specific delegation", async () => {
  const { prismaClient } = makePrisma({
    participant: makeParticipant(),
    assignments: [adminAssignment],
    delegation: activeDelegation,
  });

  const result = await assertActorContractSigningAuthority({
    ...input,
    prismaClient,
  });

  assert.equal(result.authorityType, "DELEGATED");
  assert.equal(result.delegationId, "delegation-1");
});

test("assigned Manager cannot sign without explicit delegation", async () => {
  const { prismaClient } = makePrisma({
    participant: makeParticipant(),
    assignments: [managerAssignment],
  });

  await assert.rejects(
    assertActorContractSigningAuthority({ ...input, prismaClient }),
    {
      message: "The signer has no active Actor-specific signing delegation.",
      statusCode: 403,
    },
  );
});

test("assigned Manager can sign with active Actor-specific delegation", async () => {
  const { prismaClient } = makePrisma({
    participant: makeParticipant(),
    assignments: [managerAssignment],
    delegation: activeDelegation,
  });

  const result = await assertActorContractSigningAuthority({
    ...input,
    prismaClient,
  });

  assert.equal(result.authorityType, "DELEGATED");
  assert.equal(result.delegationId, "delegation-1");
});

test("Manager who is no longer responsible for the Actor is denied", async () => {
  const { prismaClient, calls } = makePrisma({
    participant: makeParticipant({
      responsibleManagerId: "another-manager",
    }),
    assignments: [managerAssignment],
    delegation: activeDelegation,
  });

  await assert.rejects(
    assertActorContractSigningAuthority({ ...input, prismaClient }),
    {
      message: "The Manager is no longer responsible for this Actor.",
      statusCode: 403,
    },
  );

  assert.equal(calls.delegationQuery, undefined);
});

test("revoked or otherwise inactive delegation cannot authorise signing", async () => {
  const { prismaClient, calls } = makePrisma({
    participant: makeParticipant(),
    assignments: [managerAssignment],
    delegation: null,
  });

  await assert.rejects(
    assertActorContractSigningAuthority({ ...input, prismaClient }),
    { message: "The signer has no active Actor-specific signing delegation." },
  );

  assert.equal(calls.delegationQuery.where.status, "ACTIVE");
});

test("delegation query enforces effective and expiry dates", async () => {
  const { prismaClient, calls } = makePrisma({
    participant: makeParticipant(),
    assignments: [managerAssignment],
    delegation: null,
  });

  await assert.rejects(
    assertActorContractSigningAuthority({ ...input, prismaClient }),
  );

  assert.ok(calls.delegationQuery.where.effectiveFrom.lte instanceof Date);
  assert.ok(calls.delegationQuery.where.OR.some(
    (condition) => condition.expiresAt?.gt instanceof Date,
  ));
});

test("participant must belong to the authenticated signer", async () => {
  const { prismaClient, calls } = makePrisma({
    participant: makeParticipant({ signerUserId: "different-user" }),
    assignments: [adminAssignment],
  });

  await assert.rejects(
    assertActorContractSigningAuthority({ ...input, prismaClient }),
    {
      message: "The signing participant does not belong to the authenticated signer.",
      statusCode: 403,
    },
  );

  assert.equal(calls.userQuery, undefined);
});

test("identity must be verified before signing authority is considered", async () => {
  const { prismaClient, calls } = makePrisma({
    participant: makeParticipant({ status: "PENDING" }),
    assignments: [adminAssignment],
  });

  await assert.rejects(
    assertActorContractSigningAuthority({ ...input, prismaClient }),
    {
      message: "The signer's identity must be verified before signing.",
      statusCode: 403,
    },
  );

  assert.equal(calls.userQuery, undefined);
});

test("generic envelope without an Actor link cannot use Actor signing authority", async () => {
  const { prismaClient, calls } = makePrisma({
    participant: makeParticipant({ actorId: null }),
    assignments: [adminAssignment],
  });

  await assert.rejects(
    assertActorContractSigningAuthority({ ...input, prismaClient }),
    {
      message: "This signing envelope is not linked to an active Actor in its organisation and workspace.",
      statusCode: 403,
    },
  );

  assert.equal(calls.userQuery, undefined);
});

test("inactive or non-member user cannot sign", async () => {
  const { prismaClient, calls } = makePrisma({
    participant: makeParticipant(),
    user: null,
    assignments: [adminAssignment],
  });

  await assert.rejects(
    assertActorContractSigningAuthority({ ...input, prismaClient }),
    {
      message: "The signer is not an active member of this organisation and workspace.",
      statusCode: 403,
    },
  );

  assert.equal(calls.roleQuery, undefined);
});

test("user without Admin or Manager signing permission is denied", async () => {
  const { prismaClient, calls } = makePrisma({
    participant: makeParticipant(),
    assignments: [],
  });

  await assert.rejects(
    assertActorContractSigningAuthority({ ...input, prismaClient }),
    {
      message: "The signer does not have the required Actor contract signing permission.",
      statusCode: 403,
    },
  );

  assert.equal(calls.delegationQuery, undefined);
});

test("Actor must belong to the envelope organisation and workspace", async () => {
  const { prismaClient, calls } = makePrisma({
    participant: makeParticipant({
      actorWorkspaceId: "different-workspace",
    }),
    assignments: [adminAssignment],
  });

  await assert.rejects(
    assertActorContractSigningAuthority({ ...input, prismaClient }),
    {
      message: "This signing envelope is not linked to an active Actor in its organisation and workspace.",
      statusCode: 403,
    },
  );

  assert.equal(calls.userQuery, undefined);
});

test("Owner/Admin with an additional Manager role does not need to be assigned Manager", async () => {
  const { prismaClient } = makePrisma({
    participant: makeParticipant({
      businessOwnerUserId: "signer-1",
      responsibleManagerId: "another-manager",
    }),
    assignments: [adminAssignment, managerAssignment],
  });

  const result = await assertActorContractSigningAuthority({
    ...input,
    prismaClient,
  });

  assert.equal(result.authorityType, "OWNER_ADMIN");
});

test("transaction uses serializable isolation", async () => {
  const { prismaClient, calls } = makePrisma({
    participant: makeParticipant({
      businessOwnerUserId: "signer-1",
    }),
    assignments: [adminAssignment],
  });

  await assertActorContractSigningAuthority({
    ...input,
    prismaClient,
  });

  assert.equal(calls.transactionOptions.isolationLevel, "Serializable");
});

const eligibilityInput = {
  actorId: "actor-1",
  organizationId: "org-1",
  workspaceId: "workspace-1",
  signerUserId: "signer-1",
};

test("pre-launch eligibility allows the registered Owner/Admin", async () => {
  const { prismaClient, calls } = makePrisma({
    actor: {
      id: "actor-1",
      organizationId: "org-1",
      workspaceId: "workspace-1",
      isActive: true,
      responsibleManagerId: "another-manager",
      organization: { businessOwnerUserId: "signer-1" },
    },
    assignments: [adminAssignment],
  });

  const result = await assertActorContractSignerEligibility({
    ...eligibilityInput,
    prismaClient,
  });

  assert.equal(result.authorised, true);
  assert.equal(result.authorityType, "OWNER_ADMIN");
  assert.equal(result.delegationId, null);
  assert.equal(calls.actorQuery.where.id, "actor-1");
  assert.equal(calls.delegationQuery, undefined);
});

test("pre-launch eligibility requires active delegation for a responsible Manager", async () => {
  const { prismaClient } = makePrisma({
    assignments: [managerAssignment],
    delegation: activeDelegation,
  });

  const result = await assertActorContractSignerEligibility({
    ...eligibilityInput,
    prismaClient,
  });

  assert.equal(result.authorised, true);
  assert.equal(result.authorityType, "DELEGATED");
  assert.equal(result.delegationId, "delegation-1");
});

test("pre-launch eligibility rejects a Manager who is no longer responsible", async () => {
  const { prismaClient, calls } = makePrisma({
    actor: {
      id: "actor-1",
      organizationId: "org-1",
      workspaceId: "workspace-1",
      isActive: true,
      responsibleManagerId: "another-manager",
      organization: { businessOwnerUserId: "owner-1" },
    },
    assignments: [managerAssignment],
    delegation: activeDelegation,
  });

  await assert.rejects(
    assertActorContractSignerEligibility({
      ...eligibilityInput,
      prismaClient,
    }),
    {
      message: "The Manager is no longer responsible for this Actor.",
      statusCode: 403,
    },
  );

  assert.equal(calls.delegationQuery, undefined);
});

test("pre-launch eligibility rejects a missing or inactive Actor", async () => {
  const { prismaClient, calls } = makePrisma({
    actor: null,
  });

  await assert.rejects(
    assertActorContractSignerEligibility({
      ...eligibilityInput,
      prismaClient,
    }),
    {
      message: "This signing envelope is not linked to an active Actor in its organisation and workspace.",
      statusCode: 403,
    },
  );

  assert.equal(calls.userQuery, undefined);
});

test("pre-launch eligibility uses Serializable isolation", async () => {
  const { prismaClient, calls } = makePrisma({
    actor: {
      id: "actor-1",
      organizationId: "org-1",
      workspaceId: "workspace-1",
      isActive: true,
      responsibleManagerId: "another-manager",
      organization: { businessOwnerUserId: "signer-1" },
    },
    assignments: [adminAssignment],
  });

  await assertActorContractSignerEligibility({
    ...eligibilityInput,
    prismaClient,
  });

  assert.equal(calls.transactionOptions.isolationLevel, "Serializable");
});
