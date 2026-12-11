import test from "node:test";
import assert from "node:assert/strict";
import { createPlatformOverviewHandler } from "./platform.routes.js";

function createResponse() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

function createPrismaStub() {
  const counts = {
    organization: [12, 9],
    workspace: [20, 15],
    user: [40, 32],
    platformAdministrator: {
      ACTIVE: 2,
      SUSPENDED: 1,
      REVOKED: 3,
    },
  };

  return {
    organization: {
      async count(args) {
        return args?.where?.isActive === true ? counts.organization[1] : counts.organization[0];
      },
    },
    workspace: {
      async count(args) {
        return args?.where?.isActive === true ? counts.workspace[1] : counts.workspace[0];
      },
    },
    user: {
      async count(args) {
        return args?.where?.isActive === true ? counts.user[1] : counts.user[0];
      },
    },
    platformAdministrator: {
      async count(args) {
        return counts.platformAdministrator[args.where.status];
      },
    },
  };
}

test("returns aggregate platform overview to an authorised platform administrator", async () => {
  let checkedUserId;
  const handler = createPlatformOverviewHandler({
    prismaClient: createPrismaStub(),
    checkPlatformAdministrator: async (_db, userId) => {
      checkedUserId = userId;
      return true;
    },
  });
  const res = createResponse();

  await handler({ user: { id: "platform-user-1" } }, res);

  assert.equal(checkedUserId, "platform-user-1");
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    success: true,
    overview: {
      organisations: { total: 12, active: 9, inactive: 3 },
      workspaces: { total: 20, active: 15, inactive: 5 },
      users: { total: 40, active: 32, inactive: 8 },
      platformAdministrators: {
        active: 2,
        suspended: 1,
        revoked: 3,
        total: 6,
      },
    },
  });
});

test("rejects requests without an authenticated user", async () => {
  let authorityChecks = 0;
  const handler = createPlatformOverviewHandler({
    prismaClient: createPrismaStub(),
    checkPlatformAdministrator: async () => {
      authorityChecks += 1;
      return true;
    },
  });
  const res = createResponse();

  await handler({}, res);

  assert.equal(res.statusCode, 401);
  assert.equal(authorityChecks, 0);
});

test("rejects users without active platform administrator authority", async () => {
  const handler = createPlatformOverviewHandler({
    prismaClient: createPrismaStub(),
    checkPlatformAdministrator: async () => false,
  });
  const res = createResponse();

  await handler({ user: { id: "ordinary-user-1" } }, res);

  assert.equal(res.statusCode, 403);
  assert.equal(res.body.success, false);
});

test("does not expose internal database errors", async () => {
  const originalError = console.error;
  console.error = () => {};

  try {
    const handler = createPlatformOverviewHandler({
      prismaClient: {
        organization: {
          async count() {
            throw new Error("sensitive database detail");
          },
        },
        workspace: { count: async () => 0 },
        user: { count: async () => 0 },
        platformAdministrator: { count: async () => 0 },
      },
      checkPlatformAdministrator: async () => true,
    });
    const res = createResponse();

    await handler({ user: { id: "platform-user-1" } }, res);

    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.body, {
      success: false,
      message: "Platform overview could not be loaded.",
    });
    assert.equal(JSON.stringify(res.body).includes("sensitive database detail"), false);
  } finally {
    console.error = originalError;
  }
});