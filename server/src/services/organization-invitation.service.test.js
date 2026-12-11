import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import dotenv from "dotenv";

const testDirectory = dirname(fileURLToPath(import.meta.url));

dotenv.config({
  path: resolve(testDirectory, "../../.env"),
  quiet: true,
});

const {
  listAssignableOrganizationRoles,
  createOrganizationInvitation,
  listOrganizationInvitations,
  revokeOrganizationInvitation,
  acceptOrganizationInvitation,
} = await import("./organization-invitation.service.js");

const NOW = new Date("2026-12-04T12:00:00.000Z");
const TOKEN = "test-invitation-token-that-is-long-enough-123456";
const TOKEN_HASH = createHash("sha256").update(TOKEN).digest("hex");

const organization = {
  id: "org-1",
  name: "Test Organisation",
  isActive: true,
};

const role = {
  id: "role-1",
  name: "Organization Manager",
  permissions: [
    { permission: { name: "content.read" } },
  ],
};

function makeDatabase(overrides = {}) {
  const calls = {
    transactions: 0,
    invitationsCreated: [],
    invitationsUpdated: [],
    invitationUpdateMany: [],
    workspaceMemberships: [],
    organizationMemberships: [],
    userRolesCreated: [],
    auditLogs: [],
  };

  const invitation = {
    id: "invitation-1",
    organizationId: "org-1",
    workspaceId: null,
    roleId: "role-1",
    email: "new.user@example.com",
    tokenHash: TOKEN_HASH,
    expiresAt: new Date("2026-12-11T12:00:00.000Z"),
    acceptedAt: null,
    revokedAt: null,
    organization,
    workspace: null,
    role,
    ...overrides.invitation,
  };

  const db = {
    organization: {
      async findFirst() {
        return overrides.organization === undefined
          ? organization
          : overrides.organization;
      },
    },

    organizationMember: {
      async findFirst() {
        return overrides.organizationMembership === undefined
          ? { id: "membership-admin" }
          : overrides.organizationMembership;
      },
      async upsert(args) {
        calls.organizationMemberships.push(args);
        return { id: "membership-new" };
      },
    },

    workspaceMember: {
      async upsert(args) {
        calls.workspaceMemberships.push(args);
        return { id: "workspace-membership" };
      },
      async createMany(args) {
        calls.workspaceMemberships.push(args);
        return { count: args.data.length };
      },
    },

    workspace: {
      async findFirst() {
        return overrides.selectedWorkspace === undefined
          ? { id: "workspace-1", name: "Main Workspace", isActive: true }
          : overrides.selectedWorkspace;
      },
      async findMany() {
        return overrides.activeWorkspaces ?? [
          { id: "workspace-1" },
          { id: "workspace-2" },
        ];
      },
    },

    user: {
      async findUnique(args) {
        if (args.where.id) {
          return overrides.authenticatedUser ?? {
            id: "user-1",
            email: "new.user@example.com",
            firstName: "New",
            lastName: "User",
            isActive: true,
          };
        }

        return overrides.existingUser ?? null;
      },
      async create(args) {
        calls.userCreated = args;
        return {
          id: "user-created",
          ...args.data,
          isActive: true,
        };
      },
    },

    userRole: {
      async findFirst(args) {
        if (args.where?.userId === "admin-1") {
          if (overrides.adminAssignment === false) return null;
          return { id: "admin-assignment" };
        }

        if (overrides.existingRoleAssignment) {
          return overrides.existingRoleAssignment;
        }

        return null;
      },
      async create(args) {
        calls.userRolesCreated.push(args);
        return { id: "user-role-1", ...args.data };
      },
    },

    role: {
      async findUnique() {
        return overrides.role === undefined ? role : overrides.role;
      },
      async findMany() {
        return overrides.roles ?? [
          role,
          {
            id: "protected-admin",
            name: "Organization Admin",
            description: "Protected administrator",
            permissions: [],
          },
          {
            id: "protected-platform",
            name: "Platform Operator",
            description: "Platform access",
            permissions: [
              { permission: { name: "platform:manage" } },
            ],
          },
          {
            id: "protected-platform-name",
            name: "platform_admin",
            description: "Platform administrator",
            permissions: [],
          },
        ];
      },
    },

    organizationInvitation: {
      async findFirst(args) {
        if (overrides.findInvitation) {
          return overrides.findInvitation(args);
        }

        if (args.where?.id) {
          return overrides.revokeInvitation === undefined
            ? invitation
            : overrides.revokeInvitation;
        }

        return overrides.activeInvitation ?? null;
      },

      async findMany() {
        return [{ id: "invitation-1", email: invitation.email }];
      },

      async findUnique() {
        return overrides.acceptInvitation === undefined
          ? invitation
          : overrides.acceptInvitation;
      },

      async create(args) {
        calls.invitationsCreated.push(args);
        return { id: "invitation-created", ...args.data };
      },

      async update(args) {
        calls.invitationsUpdated.push(args);
        return { id: args.where.id, ...args.data };
      },

      async updateMany(args) {
        calls.invitationUpdateMany.push(args);
        return { count: 0 };
      },
    },

    auditLog: {
      async create(args) {
        calls.auditLogs.push(args);
        return { id: `audit-${calls.auditLogs.length}` };
      },
    },

    async $transaction(callback, options) {
      calls.transactions += 1;
      calls.transactionOptions = options;
      return callback(db);
    },
  };

  return { db, calls, invitation };
}

const baseInput = {
  organizationId: "org-1",
  invitedById: "admin-1",
  email: " New.User@Example.com ",
  roleId: "role-1",
  publicBaseUrl: "https://example.com",
  now: NOW,
};

test("creates invitation with hashed token and sends email", async () => {
  const { db, calls } = makeDatabase();
  let sentMessage;

  const result = await createOrganizationInvitation({
    ...baseInput,
    prismaClient: db,
    sendEmail: async (message) => {
      sentMessage = message;
    },
  });

  assert.equal(result.email, "new.user@example.com");
  assert.equal(result.deliveryStatus, "SENT");
  assert.equal(result.expiresAt.toISOString(), "2026-12-11T12:00:00.000Z");

  assert.equal(calls.invitationsCreated.length, 1);

  const stored = calls.invitationsCreated[0].data;
  assert.match(stored.tokenHash, /^[a-f0-9]{64}$/);
  assert.equal(stored.email, "new.user@example.com");
  assert.equal(stored.tokenHash === sentMessage.text, false);

  const invitationUrl = new URL(
    sentMessage.text.match(/https:\/\/\S+/)[0]
  );
  assert.equal(invitationUrl.pathname, "/accept-invitation");
  assert.equal(invitationUrl.searchParams.has("token"), true);
  assert.notEqual(invitationUrl.searchParams.get("token"), stored.tokenHash);

  assert.equal(calls.auditLogs[0].data.action, "ORGANIZATION_INVITATION_CREATED");
  assert.equal(calls.transactionOptions.isolationLevel, "Serializable");
});

test("rejects invitation creation by a user without Organization Admin assignment", async () => {
  const { db, calls } = makeDatabase({ adminAssignment: false });

  await assert.rejects(
    createOrganizationInvitation({
      ...baseInput,
      prismaClient: db,
      sendEmail: async () => assert.fail("Email must not be sent"),
    }),
    (error) => error.statusCode === 403
  );

  assert.equal(calls.invitationsCreated.length, 0);
});

test("rejects protected administrator roles", async () => {
  const protectedRole = {
    id: "protected-role",
    name: "Organization Admin",
    permissions: [],
  };

  const { db, calls } = makeDatabase({ role: protectedRole });

  await assert.rejects(
    createOrganizationInvitation({
      ...baseInput,
      prismaClient: db,
      roleId: "protected-role",
      sendEmail: async () => assert.fail("Email must not be sent"),
    }),
    (error) => error.statusCode === 403
  );

  assert.equal(calls.invitationsCreated.length, 0);
});

test("revokes invitation when email delivery fails", async () => {
  const { db, calls } = makeDatabase();

  await assert.rejects(
    createOrganizationInvitation({
      ...baseInput,
      prismaClient: db,
      sendEmail: async () => {
        throw new Error("SMTP unavailable");
      },
    }),
    (error) => error.statusCode === 502
  );

  assert.equal(calls.invitationsCreated.length, 1);
  assert.equal(calls.invitationsUpdated.length, 1);
  assert.ok(calls.invitationsUpdated[0].data.revokedAt);
});

test("rejects revocation of an expired invitation", async () => {
  const expiredInvitation = {
    id: "invitation-1",
    organizationId: "org-1",
    workspaceId: null,
    email: "new.user@example.com",
    expiresAt: new Date("2026-12-03T12:00:00.000Z"),
  };

  const { db, calls } = makeDatabase({
    revokeInvitation: expiredInvitation,
  });

  await assert.rejects(
    revokeOrganizationInvitation({
      organizationId: "org-1",
      invitationId: "invitation-1",
      requestingUserId: "admin-1",
      prismaClient: db,
      now: NOW,
    }),
    (error) => error.statusCode === 409
  );

  assert.equal(calls.invitationsUpdated.length, 0);
});

test("lists invitations only after verifying Organization Admin access", async () => {
  const { db } = makeDatabase();

  const result = await listOrganizationInvitations({
    organizationId: "org-1",
    requestingUserId: "admin-1",
    prismaClient: db,
  });

  assert.equal(result.length, 1);

  const denied = makeDatabase({ adminAssignment: false });

  await assert.rejects(
    listOrganizationInvitations({
      organizationId: "org-1",
      requestingUserId: "ordinary-user",
      prismaClient: denied.db,
    }),
    (error) => error.statusCode === 403
  );
});

test("accepts organisation-wide invitation and adds membership to active workspaces", async () => {
  const { db, calls } = makeDatabase();

  const result = await acceptOrganizationInvitation({
    token: TOKEN,
    authenticatedUserId: "user-1",
    prismaClient: db,
    now: NOW,
  });

  assert.equal(result.user.id, "user-1");
  assert.equal(result.organization.id, "org-1");
  assert.equal(result.role.name, "Organization Manager");

  assert.equal(calls.organizationMemberships.length, 1);
  assert.equal(calls.workspaceMemberships.length, 1);

  const workspaceData = calls.workspaceMemberships[0].data;
  assert.equal(workspaceData.length, 2);
  assert.deepEqual(
    workspaceData.map((entry) => entry.workspaceId),
    ["workspace-1", "workspace-2"]
  );

  assert.equal(calls.userRolesCreated.length, 1);
  assert.equal(calls.userRolesCreated[0].data.isOrganizationAdmin, false);
  assert.equal(calls.invitationsUpdated[0].data.acceptedAt.toISOString(), NOW.toISOString());
  assert.equal(calls.auditLogs[0].data.action, "ORGANIZATION_INVITATION_ACCEPTED");
  assert.equal(calls.transactionOptions.isolationLevel, "Serializable");
});
test("lists only assignable roles after verifying Organization Admin authority", async () => {
  const { db } = makeDatabase();

  const roles = await listAssignableOrganizationRoles({
    organizationId: "org-1",
    requestingUserId: "admin-1",
    prismaClient: db,
  });

  assert.deepEqual(
    roles.map((item) => item.id),
    ["role-1"]
  );
  assert.equal(roles[0].name, "Organization Manager");
  assert.equal("permissions" in roles[0], false);
});

test("role catalogue rejects users without Organization Admin authority", async () => {
  const { db } = makeDatabase({ adminAssignment: false });

  await assert.rejects(
    listAssignableOrganizationRoles({
      organizationId: "org-1",
      requestingUserId: "admin-1",
      prismaClient: db,
    }),
    /Only the Organization Admin/
  );
});