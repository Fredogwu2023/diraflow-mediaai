import assert from "node:assert/strict";
import test from "node:test";
import {
  createRequireOrganizationSigningAccess,
} from "./organization-signing-access.middleware.js";

function responseRecorder() {
  return {
    statusCode: null,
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

function middlewareDb({
  organization = true,
  membership = true,
  workspace = true,
  workspaceMembership = true,
} = {}) {
  return {
    organization: {
      findFirst: async () => organization ? { id: "org-1" } : null,
    },
    organizationMember: {
      findFirst: async () => membership ? { id: "member-1" } : null,
    },
    workspace: {
      findFirst: async () => workspace ? { id: "workspace-1" } : null,
    },
    workspaceMember: {
      findFirst: async () =>
        workspaceMembership ? { id: "workspace-member-1" } : null,
    },
  };
}

function request({
  userId = "user-1",
  organizationId = "org-1",
  workspaceId = null,
} = {}) {
  return {
    user: userId ? { id: userId } : null,
    headers: {
      ...(organizationId ? { "x-organization-id": organizationId } : {}),
      ...(workspaceId ? { "x-workspace-id": workspaceId } : {}),
    },
  };
}

test("allows an owner/member when organisation signing access is confirmed", async () => {
  const req = request();
  const res = responseRecorder();
  let nextCalled = false;
  let accessArgs;

  const middleware = createRequireOrganizationSigningAccess({
    checkAccess: async (args) => {
      accessArgs = args;
      return true;
    },
  }, middlewareDb());

  await middleware(req, res, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, true);
  assert.equal(req.organizationId, "org-1");
  assert.equal(req.workspaceId, null);
  assert.equal(accessArgs.organizationId, "org-1");
  assert.equal(accessArgs.userId, "user-1");
});

test("denies a member without an organisation signing grant", async () => {
  const req = request();
  const res = responseRecorder();
  let nextCalled = false;

  const middleware = createRequireOrganizationSigningAccess({
    checkAccess: async () => false,
  }, middlewareDb());

  await middleware(req, res, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 403);
});

test("requires active organisation membership even when access checker approves", async () => {
  const req = request();
  const res = responseRecorder();
  let nextCalled = false;

  const middleware = createRequireOrganizationSigningAccess({
    checkAccess: async () => true,
  }, middlewareDb({ membership: false }));

  await middleware(req, res, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 403);
});

test("validates workspace membership without bypassing organisation access", async () => {
  const req = request({ workspaceId: "workspace-1" });
  const res = responseRecorder();
  let nextCalled = false;
  let accessChecked = false;

  const middleware = createRequireOrganizationSigningAccess({
    checkAccess: async () => {
      accessChecked = true;
      return true;
    },
  }, middlewareDb({ workspaceMembership: false }));

  await middleware(req, res, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, false);
  assert.equal(accessChecked, false);
  assert.equal(res.statusCode, 403);
});

test("supports context-only mode for grant/revoke routes", async () => {
  const req = request();
  const res = responseRecorder();
  let nextCalled = false;

  const middleware = createRequireOrganizationSigningAccess({
    requireAccess: false,
    checkAccess: async () => {
      throw new Error("Access checker must not run in context-only mode.");
    },
  }, middlewareDb());

  await middleware(req, res, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, true);
  assert.equal(req.organizationId, "org-1");
});

test("rejects missing authentication and organisation context", async () => {
  const middleware = createRequireOrganizationSigningAccess(
    {},
    middlewareDb(),
  );

  const unauthenticatedResponse = responseRecorder();
  await middleware(
    request({ userId: null }),
    unauthenticatedResponse,
    () => assert.fail("next must not be called"),
  );
  assert.equal(unauthenticatedResponse.statusCode, 401);

  const missingOrgResponse = responseRecorder();
  await middleware(
    request({ organizationId: null }),
    missingOrgResponse,
    () => assert.fail("next must not be called"),
  );
  assert.equal(missingOrgResponse.statusCode, 400);
});