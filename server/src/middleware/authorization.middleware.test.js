import test from "node:test";
import assert from "node:assert/strict";
import { createRequirePermission } from "./authorization.middleware.js";

function createDb(options = {}) {
  return {
    organization: {
      findFirst: async () => options.organization === undefined
        ? { id: "org-1" }
        : options.organization,
    },
    workspace: {
      findFirst: async () => options.workspace === undefined
        ? { id: "workspace-1", organizationId: "org-1" }
        : options.workspace,
    },
    platformAdministrator: {
      findFirst: async () => options.platformAdmin ?? null,
    },
    userRole: {
      findFirst: async (query) => {
        if (query.where.organizationId === null) {
          return options.platformRole ?? null;
        }
        options.onScopedRoleQuery?.(query);

        if (options.scopedRole !== undefined) {
          return options.scopedRole;
        }

        const requiredPermission =
          query.where.role.permissions.some.permission.name;
        const grantedPermissions = options.permissions ?? ["content.publish"];

        return grantedPermissions.includes(requiredPermission)
          ? { role: { name: options.roleName ?? "Finance Manager" } }
          : null;
      },
    },
    organizationMember: {
      findFirst: async () => options.organizationMember === undefined
        ? { userId: "user-1", organizationId: "org-1" }
        : options.organizationMember,
    },
    workspaceMember: {
      findFirst: async () => options.workspaceMember === undefined
        ? { userId: "user-1", workspaceId: "workspace-1" }
        : options.workspaceMember,
    },
  };
}

function createRequest(user = { id: "user-1" }) {
  return {
    user,
    headers: {
      "x-organization-id": "org-1",
      "x-workspace-id": "workspace-1",
    },
  };
}

async function invoke(permission, db, req = createRequest()) {
  const res = {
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

  let nextCalled = false;
  const middleware = createRequirePermission(db)(permission);

  await middleware(req, res, () => {
    nextCalled = true;
  });

  return { req, res, nextCalled };
}

test("rejects requests without an authenticated user", async () => {
  const result = await invoke("content.read", createDb(), createRequest(null));

  assert.equal(result.res.statusCode, 401);
  assert.equal(result.nextCalled, false);
});

test("requires organisation and workspace context", async () => {
  const req = createRequest();
  delete req.headers["x-workspace-id"];

  const result = await invoke("content.read", createDb(), req);

  assert.equal(result.res.statusCode, 400);
  assert.equal(result.nextCalled, false);
});

test("rejects an inactive or unavailable organisation", async () => {
  const result = await invoke(
    "platform:manage",
    createDb({ organization: null }),
    createRequest()
  );

  assert.equal(result.res.statusCode, 403);
  assert.equal(result.nextCalled, false);
});

test("rejects a workspace outside the requested organisation", async () => {
  const result = await invoke(
    "platform:manage",
    createDb({ workspace: null }),
    createRequest()
  );

  assert.equal(result.res.statusCode, 403);
  assert.equal(result.nextCalled, false);
});

test("allows an active platform administrator to manage the platform", async () => {
  const db = createDb({
    platformAdmin: { userId: "user-1", status: "ACTIVE" },
    platformRole: { role: { name: "platform_admin" } },
    organizationMember: null,
    workspaceMember: null,
  });

  const result = await invoke("platform:manage", db);

  assert.equal(result.res.statusCode, 200);
  assert.equal(result.nextCalled, true);
  assert.equal(result.req.isPlatformAdmin, true);
  assert.equal(result.req.organizationId, "org-1");
  assert.equal(result.req.workspaceId, "workspace-1");
});

test("does not let a platform administrator bypass content permissions", async () => {
  const db = createDb({
    platformAdmin: { userId: "user-1", status: "ACTIVE" },
    platformRole: { role: { name: "platform_admin" } },
    organizationMember: null,
    workspaceMember: null,
  });

  const result = await invoke("content.publish", db);

  assert.equal(result.res.statusCode, 403);
  assert.equal(result.nextCalled, false);
});

test("allows an ordinary member with the required scoped permission", async () => {
  const result = await invoke("content.publish", createDb());

  assert.equal(result.res.statusCode, 200);
  assert.equal(result.nextCalled, true);
  assert.equal(result.req.permission, "content.publish");
  assert.equal(result.req.organizationId, "org-1");
  assert.equal(result.req.workspaceId, "workspace-1");
});

test("rejects an ordinary user without workspace membership", async () => {
  const result = await invoke(
    "content.read",
    createDb({ workspaceMember: null })
  );

  assert.equal(result.res.statusCode, 403);
  assert.equal(result.nextCalled, false);
});

test("rejects an ordinary user without the required scoped role", async () => {
  const result = await invoke(
    "content.publish",
    createDb({ scopedRole: null })
  );

  assert.equal(result.res.statusCode, 403);
  assert.equal(result.nextCalled, false);
});

test("includes organisation-wide, organisation-workspace, and workspace-only role scopes", async () => {
  let capturedQuery;

  const db = createDb({
    onScopedRoleQuery: (query) => {
      capturedQuery = query;
    },
  });

  const result = await invoke("content.publish", db);

  assert.equal(result.nextCalled, true);
  assert.deepEqual(capturedQuery.where.OR, [
    { organizationId: "org-1", workspaceId: null },
    { organizationId: "org-1", workspaceId: "workspace-1" },
    { organizationId: null, workspaceId: "workspace-1" },
  ]);
});


test("denies consent management when a role only has actor profile management", async () => {
  const result = await invoke(
    "actors.consent.manage",
    createDb({ permissions: ["actors.manage"] })
  );

  assert.equal(result.res.statusCode, 403);
  assert.equal(result.nextCalled, false);
  assert.equal(result.res.body.requiredPermission, "actors.consent.manage");
});

test("allows consent management when the role has the explicit consent permission", async () => {
  const result = await invoke(
    "actors.consent.manage",
    createDb({ permissions: ["actors.consent.manage"] })
  );

  assert.equal(result.res.statusCode, 200);
  assert.equal(result.nextCalled, true);
  assert.equal(result.req.permission, "actors.consent.manage");
});
