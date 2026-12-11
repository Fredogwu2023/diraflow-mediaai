import test from "node:test";
import assert from "node:assert/strict";
import { isActivePlatformAdministrator } from "./platform-admin-authority.service.js";

function makePrisma({ administrator, platformRole } = {}) {
  const calls = {};
  return {
    calls,
    prisma: {
      platformAdministrator: {
        findFirst: async (args) => {
          calls.administratorQuery = args;
          return administrator ?? null;
        },
      },
      userRole: {
        findFirst: async (args) => {
          calls.roleQuery = args;
          return platformRole ?? null;
        },
      },
    },
  };
}

test("active platform administrator with global platform role is recognised", async () => {
  const { prisma, calls } = makePrisma({
    administrator: { id: "platform-admin-1" },
    platformRole: { id: "role-assignment-1" },
  });

  assert.equal(await isActivePlatformAdministrator(prisma, "user-1"), true);
  assert.equal(calls.administratorQuery.where.status, "ACTIVE");
  assert.equal(calls.roleQuery.where.organizationId, null);
  assert.equal(calls.roleQuery.where.workspaceId, null);
  assert.equal(
    calls.roleQuery.where.role.permissions.some.permission.name,
    "platform:manage",
  );
});

test("missing active platform administrator record is rejected", async () => {
  const { prisma, calls } = makePrisma();

  assert.equal(await isActivePlatformAdministrator(prisma, "user-1"), false);
  assert.equal(calls.roleQuery, undefined);
});

test("platform administrator without global platform role is rejected", async () => {
  const { prisma } = makePrisma({
    administrator: { id: "platform-admin-1" },
  });

  assert.equal(await isActivePlatformAdministrator(prisma, "user-1"), false);
});

test("missing user identity is rejected without database access", async () => {
  const { prisma, calls } = makePrisma();

  assert.equal(await isActivePlatformAdministrator(prisma, null), false);
  assert.equal(calls.administratorQuery, undefined);
});
