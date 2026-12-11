import test from "node:test";
import assert from "node:assert/strict";
import {
  grantActorSigningDelegation,
  revokeActorSigningDelegation,
  listActorSigningDelegations,
} from "./actor-signing-delegation.service.js";

function makePrisma(overrides = {}) {
  const calls = {
    actor: 0,
    signer: 0,
    delegationCreate: 0,
    delegationUpdate: 0,
    audit: [],
  };

  const tx = {
    userRole: {
      findFirst: async () => ({ id: "admin-role-assignment" }),
    },
    actor: {
      findFirst: async () => {
        calls.actor += 1;
        return {
          id: "actor-1",
          responsibleManagerId: "manager-1",
        };
      },
    },
    user: {
      findFirst: async () => {
        calls.signer += 1;
        return {
          id: "manager-1",
          userRoles: [{
            role: { name: "Organization Manager" },
            workspaceId: "workspace-1",
            isOrganizationAdmin: false,
          }],
        };
      },
    },
    organization: {
      findFirst: async () => ({ businessOwnerUserId: "owner-1" }),
    },
    actorSigningDelegation: {
      findFirst: async () => null,
      create: async ({ data }) => {
        calls.delegationCreate += 1;
        return { id: "delegation-1", ...data };
      },
      updateMany: async () => {
        calls.delegationUpdate += 1;
        return { count: 1 };
      },
      findMany: async (args) => {
        calls.listQuery = args;
        return [];
      },
    },
    auditLog: {
      create: async ({ data }) => {
        calls.audit.push(data);
        return data;
      },
    },
  };

  Object.assign(tx.userRole, overrides.userRole);
  Object.assign(tx.actor, overrides.actor);
  Object.assign(tx.user, overrides.user);
  Object.assign(tx.organization, overrides.organization);
  Object.assign(tx.actorSigningDelegation, overrides.actorSigningDelegation);
  Object.assign(tx.auditLog, overrides.auditLog);

  const prismaClient = {
    $transaction: async (callback, options) => {
      calls.transactionOptions = options;
      return callback(tx);
    },
    actorSigningDelegation: {
      findMany: async (args) => {
        calls.listQuery = args;
        return [];
      },
    },
  };

  return { prismaClient, calls, tx };
}

const grantInput = {
  organizationId: "org-1",
  workspaceId: "workspace-1",
  actorId: "actor-1",
  actingUserId: "admin-1",
  signerUserId: "manager-1",
  reason: "Responsible Manager authorised to sign this Actor agreement.",
};

test("grant allows the Admin to delegate to the assigned active Manager and audits it", async () => {
  const { prismaClient, calls } = makePrisma();

  const result = await grantActorSigningDelegation({
    ...grantInput,
    prismaClient,
  });

  assert.equal(result.id, "delegation-1");
  assert.equal(result.organizationId, "org-1");
  assert.equal(result.workspaceId, "workspace-1");
  assert.equal(result.actorId, "actor-1");
  assert.equal(result.signerUserId, "manager-1");
  assert.equal(calls.delegationCreate, 1);
  assert.equal(calls.audit.length, 1);
  assert.equal(calls.audit[0].action, "ACTOR_SIGNING_DELEGATION_GRANTED");
  assert.equal(calls.audit[0].resourceId, "delegation-1");
  assert.equal(calls.transactionOptions.isolationLevel, "Serializable");
});

test("grant rejects a user who is not the organisation Admin before accessing the Actor", async () => {
  const { prismaClient, calls } = makePrisma({
    userRole: { findFirst: async () => null },
  });

  await assert.rejects(
    grantActorSigningDelegation({
      ...grantInput,
      prismaClient,
    }),
    {
      message: "Only the active Organization Admin can grant or revoke Actor signing authority.",
      statusCode: 403,
    },
  );

  assert.equal(calls.actor, 0);
  assert.equal(calls.delegationCreate, 0);
  assert.equal(calls.audit.length, 0);
});

test("grant rejects an Actor outside the supplied organisation and workspace", async () => {
  const { prismaClient, calls } = makePrisma({
    actor: { findFirst: async () => null },
  });

  await assert.rejects(
    grantActorSigningDelegation({
      ...grantInput,
      prismaClient,
    }),
    {
      message: "Active Actor was not found in this organisation and workspace.",
      statusCode: 404,
    },
  );

  assert.equal(calls.signer, 0);
  assert.equal(calls.delegationCreate, 0);
});

test("grant rejects a Manager who is not responsible for the Actor", async () => {
  const { prismaClient, calls } = makePrisma({
    actor: {
      findFirst: async () => ({
        id: "actor-1",
        responsibleManagerId: "different-manager",
      }),
    },
  });

  await assert.rejects(
    grantActorSigningDelegation({
      ...grantInput,
      prismaClient,
    }),
    {
      message: "A Manager can receive signing authority only for an Actor assigned to that Manager.",
      statusCode: 403,
    },
  );

  assert.equal(calls.delegationCreate, 0);
  assert.equal(calls.audit.length, 0);
});

test("grant rejects a duplicate active delegation", async () => {
  const { prismaClient, calls } = makePrisma({
    actorSigningDelegation: {
      findFirst: async () => ({ id: "existing-delegation" }),
    },
  });

  await assert.rejects(
    grantActorSigningDelegation({
      ...grantInput,
      prismaClient,
    }),
    {
      message: "This signer already has an active delegation for this Actor.",
      statusCode: 409,
    },
  );

  assert.equal(calls.delegationCreate, 0);
  assert.equal(calls.audit.length, 0);
});

test("grant rejects a blank reason", async () => {
  const { prismaClient, calls } = makePrisma();

  await assert.rejects(
    grantActorSigningDelegation({
      ...grantInput,
      reason: "   ",
      prismaClient,
    }),
    { message: "Delegation reason is required." },
  );

  assert.equal(calls.delegationCreate, 0);
});

test("revoke requires the organisation Admin and records revocation audit", async () => {
  const existing = {
    id: "delegation-1",
    signerUserId: "manager-1",
    reason: "Original grant reason",
  };

  const { prismaClient, calls } = makePrisma({
    actorSigningDelegation: {
      findFirst: async () => existing,
      updateMany: async () => {
        calls.delegationUpdate += 1;
        return { count: 1 };
      },
    },
  });

  const result = await revokeActorSigningDelegation({
    organizationId: "org-1",
    workspaceId: "workspace-1",
    actorId: "actor-1",
    delegationId: "delegation-1",
    actingUserId: "admin-1",
    reason: "Manager assignment or signing requirement has changed.",
    prismaClient,
  });

  assert.equal(result.id, "delegation-1");
  assert.equal(result.status, "REVOKED");
  assert.equal(result.revokedByUserId, "admin-1");
  assert.equal(calls.delegationUpdate, 1);
  assert.equal(calls.audit.length, 1);
  assert.equal(calls.audit[0].action, "ACTOR_SIGNING_DELEGATION_REVOKED");
  assert.equal(calls.audit[0].metadata.signerUserId, "manager-1");
});

test("revoke rejects a delegation outside the supplied organisation and workspace", async () => {
  const { prismaClient, calls } = makePrisma({
    actorSigningDelegation: {
      findFirst: async () => null,
    },
  });

  await assert.rejects(
    revokeActorSigningDelegation({
      organizationId: "org-1",
      workspaceId: "workspace-1",
      actorId: "actor-1",
      delegationId: "delegation-from-another-workspace",
      actingUserId: "admin-1",
      reason: "Revocation requested.",
      prismaClient,
    }),
    {
      message: "Active signing delegation was not found in this organisation and workspace.",
      statusCode: 404,
    },
  );

  assert.equal(calls.delegationUpdate, 0);
  assert.equal(calls.audit.length, 0);
});

test("list rejects a caller who is not the organisation Admin", async () => {
  const { prismaClient, calls } = makePrisma({
    userRole: { findFirst: async () => null },
  });

  await assert.rejects(
    listActorSigningDelegations({
      organizationId: "org-1",
      workspaceId: "workspace-1",
      actorId: "actor-1",
      actingUserId: "ordinary-user",
      prismaClient,
    }),
    {
      message: "Only the active Organization Admin can grant or revoke Actor signing authority.",
      statusCode: 403,
    },
  );

  assert.equal(calls.listQuery, undefined);
});
test("list scopes delegation records to the supplied organisation and workspace", async () => {
  const { prismaClient, calls } = makePrisma();

  await listActorSigningDelegations({
    organizationId: "org-1",
    workspaceId: "workspace-1",
    actorId: "actor-1",
    actingUserId: "admin-1",
    prismaClient,
  });

  assert.equal(calls.listQuery.where.organizationId, "org-1");
  assert.equal(calls.listQuery.where.workspaceId, "workspace-1");
  assert.equal(calls.listQuery.where.actorId, "actor-1");
  assert.equal(calls.listQuery.where.status, "ACTIVE");
});