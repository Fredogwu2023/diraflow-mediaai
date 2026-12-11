import assert from "node:assert/strict";
import test from "node:test";
import {
  hasOrganizationSigningAccess,
  listOrganizationSigningAccess,
  grantOrganizationSigningAccess,
  revokeOrganizationSigningAccess,
} from "./organization-signing-access.service.js";

function accessDb({
  ownerId = "owner-1",
  member = true,
  admin = false,
  grant = null,
} = {}) {
  const state = { grant, audits: [], updates: [], creates: [] };

  const tx = {
    organization: {
      findFirst: async () => ({
        id: "org-1",
        businessOwnerUserId: ownerId,
      }),
    },
    organizationMember: {
      findFirst: async () => member ? { id: "member-1" } : null,
    },
    organizationSigningAccess: {
      findFirst: async () => state.grant,
      findUnique: async () => state.grant,
      create: async ({ data }) => {
        const created = { id: "grant-1", ...data, revokedAt: null };
        state.grant = created;
        state.creates.push(data);
        return created;
      },
      update: async ({ where, data }) => {
        const updated = { ...state.grant, ...data };
        state.grant = updated;
        state.updates.push({ where, data });
        return updated;
      },
    },
    userRole: {
      findFirst: async () => admin ? { id: "admin-role-1" } : null,
    },
    auditLog: {
      create: async ({ data }) => {
        state.audits.push(data);
        return data;
      },
    },
  };

  return {
    state,
    db: {
      ...tx,
      $transaction: async (callback) => callback(tx),
    },
  };
}

test("registered organisation owner has automatic access", async () => {
  const { db } = accessDb();

  assert.equal(
    await hasOrganizationSigningAccess({
      organizationId: "org-1",
      userId: "owner-1",
      prismaClient: db,
    }),
    true,
  );
});

test("active organisation member needs an active explicit grant", async () => {
  const { db } = accessDb({
    grant: { id: "grant-1" },
  });

  assert.equal(
    await hasOrganizationSigningAccess({
      organizationId: "org-1",
      userId: "member-1",
      prismaClient: db,
    }),
    true,
  );

  const revokedDb = accessDb({
    grant: null,
  }).db;

  assert.equal(
    await hasOrganizationSigningAccess({
      organizationId: "org-1",
      userId: "member-1",
      prismaClient: revokedDb,
    }),
    false,
  );
});

test("grant creates an audited organisation-scoped access record", async () => {
  const { db, state } = accessDb({ admin: true });

  const result = await grantOrganizationSigningAccess({
    organizationId: "org-1",
    actingUserId: "admin-1",
    targetUserId: "member-1",
    prismaClient: db,
  });

  assert.equal(result.granted, true);
  assert.equal(result.alreadyGranted, false);
  assert.equal(state.creates.length, 1);
  assert.equal(state.creates[0].organizationId, "org-1");
  assert.equal(state.creates[0].userId, "member-1");
  assert.equal(state.audits[0].action, "ORGANIZATION_SIGNING_ACCESS_GRANTED");
});

test("revoked grant is reactivated rather than duplicated", async () => {
  const { db, state } = accessDb({
    admin: true,
    grant: {
      id: "grant-1",
      organizationId: "org-1",
      userId: "member-1",
      revokedAt: new Date("2026-12-01T00:00:00Z"),
    },
  });

  const result = await grantOrganizationSigningAccess({
    organizationId: "org-1",
    actingUserId: "admin-1",
    targetUserId: "member-1",
    prismaClient: db,
  });

  assert.equal(result.granted, true);
  assert.equal(result.alreadyGranted, false);
  assert.equal(state.creates.length, 0);
  assert.equal(state.updates.length, 1);
  assert.equal(state.updates[0].data.revokedAt, null);
  assert.equal(state.audits[0].action, "ORGANIZATION_SIGNING_ACCESS_GRANTED");
});

test("non-owner without Organisation Admin role cannot grant access", async () => {
  const { db } = accessDb({ admin: false });

  await assert.rejects(
    () => grantOrganizationSigningAccess({
      organizationId: "org-1",
      actingUserId: "ordinary-user",
      targetUserId: "member-1",
      prismaClient: db,
    }),
    { statusCode: 403 },
  );
});

test("revoking access records the revocation and audit event", async () => {
  const { db, state } = accessDb({
    admin: true,
    grant: {
      id: "grant-1",
      organizationId: "org-1",
      userId: "member-1",
      revokedAt: null,
    },
  });

  const result = await revokeOrganizationSigningAccess({
    organizationId: "org-1",
    actingUserId: "admin-1",
    targetUserId: "member-1",
    prismaClient: db,
  });

  assert.equal(result.revoked, true);
  assert.ok(state.updates[0].data.revokedAt instanceof Date);
  assert.equal(state.updates[0].data.revokedById, "admin-1");
  assert.equal(state.audits[0].action, "ORGANIZATION_SIGNING_ACCESS_REVOKED");
});

test("owner automatic access cannot be revoked", async () => {
  const { db } = accessDb();

  await assert.rejects(
    () => revokeOrganizationSigningAccess({
      organizationId: "org-1",
      actingUserId: "owner-1",
      targetUserId: "owner-1",
      prismaClient: db,
    }),
    { statusCode: 400 },
  );
});
test("lists only active organisation members with their access status", async () => {
  const activeGrantDate = new Date("2026-12-09T10:00:00Z");

  const tx = {
    organization: {
      findFirst: async () => ({
        id: "org-1",
        businessOwnerUserId: "owner-1",
      }),
    },
    userRole: {
      findFirst: async () => ({ id: "admin-role-1" }),
    },
    organizationMember: {
      findMany: async () => [
        {
          user: {
            id: "owner-1",
            email: "owner@example.com",
            firstName: "Registered",
            lastName: "Owner",
          },
        },
        {
          user: {
            id: "member-1",
            email: "member@example.com",
            firstName: "Granted",
            lastName: "Member",
          },
        },
      ],
    },
    organizationSigningAccess: {
      findMany: async () => [
        {
          userId: "member-1",
          grantedAt: activeGrantDate,
          grantedBy: {
            firstName: "Organisation",
            lastName: "Admin",
            email: "admin@example.com",
          },
        },
      ],
    },
  };

  const db = {
    $transaction: async (callback) => callback(tx),
  };

  const result = await listOrganizationSigningAccess({
    organizationId: "org-1",
    actingUserId: "admin-1",
    prismaClient: db,
  });

  assert.equal(result.members.length, 2);

  const owner = result.members.find((member) => member.id === "owner-1");
  assert.equal(owner.hasAccess, true);
  assert.equal(owner.automaticAccess, true);

  const granted = result.members.find((member) => member.id === "member-1");
  assert.equal(granted.hasAccess, true);
  assert.equal(granted.automaticAccess, false);
  assert.equal(granted.accessGrantedAt, activeGrantDate);
  assert.equal(granted.grantedBy.email, "admin@example.com");
});

test("non-manager cannot list organisation signing access", async () => {
  const tx = {
    organization: {
      findFirst: async () => ({
        id: "org-1",
        businessOwnerUserId: "owner-1",
      }),
    },
    userRole: {
      findFirst: async () => null,
    },
  };

  const db = {
    $transaction: async (callback) => callback(tx),
  };

  await assert.rejects(
    () => listOrganizationSigningAccess({
      organizationId: "org-1",
      actingUserId: "ordinary-user",
      prismaClient: db,
    }),
    { statusCode: 403 },
  );
});
