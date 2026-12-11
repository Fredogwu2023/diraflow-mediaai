import test from "node:test";
import assert from "node:assert/strict";
import {
  createRequireDocumentGovernancePermission,
} from "./document-governance-authorization.middleware.js";

const PERMISSION = "documents.governance.approve";

function createHarness({
  organization = { id: "org-1" },
  membership = { id: "org-member-1" },
  workspace = { id: "workspace-1" },
  workspaceMembership = { id: "workspace-member-1" },
  assignments = [],
} = {}) {
  const calls = [];

  const db = {
    organization: {
      findFirst: async (args) => {
        calls.push(["organization", args]);
        return organization;
      },
    },
    organizationMember: {
      findFirst: async (args) => {
        calls.push(["organizationMember", args]);
        return membership;
      },
    },
    workspace: {
      findFirst: async (args) => {
        calls.push(["workspace", args]);
        return workspace;
      },
    },
    workspaceMember: {
      findFirst: async (args) => {
        calls.push(["workspaceMember", args]);
        return workspaceMembership;
      },
    },
    userRole: {
      findMany: async (args) => {
        calls.push(["userRole", args]);
        return assignments;
      },
    },
  };

  const req = {
    user: { id: "user-1" },
    headers: {
      "x-organization-id": "org-1",
      "x-workspace-id": "workspace-1",
    },
  };

  const res = {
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

  let nextCalled = false;
  let nextError = null;

  const next = (error) => {
    nextCalled = true;
    nextError = error ?? null;
  };

  return {
    db,
    req,
    res,
    calls,
    next,
    get nextCalled() {
      return nextCalled;
    },
    get nextError() {
      return nextError;
    },
  };
}

function assignment(workspaceId) {
  return {
    workspaceId,
    role: {
      permissions: [
        { permission: { name: PERMISSION } },
      ],
    },
  };
}

async function runMiddleware(harness) {
  const middleware = createRequireDocumentGovernancePermission(
    PERMISSION,
    harness.db
  );

  await middleware(harness.req, harness.res, harness.next);
}

test("rejects invalid permission names when middleware is created", () => {
  assert.throws(
    () => createRequireDocumentGovernancePermission("signing.envelopes.read", {}),
    /document governance permission/
  );
});

test("requires authenticated user", async () => {
  const h = createHarness();
  h.req.user = undefined;

  await runMiddleware(h);

  assert.equal(h.res.statusCode, 401);
  assert.equal(h.nextCalled, false);
  assert.equal(h.calls.length, 0);
});

test("requires both organisation and workspace context", async () => {
  const h = createHarness();
  delete h.req.headers["x-workspace-id"];

  await runMiddleware(h);

  assert.equal(h.res.statusCode, 400);
  assert.equal(h.nextCalled, false);
  assert.equal(h.calls.length, 0);
});

test("rejects inactive or inaccessible organisation", async () => {
  const h = createHarness({ organization: null });

  await runMiddleware(h);

  assert.equal(h.res.statusCode, 403);
  assert.equal(h.res.body.error, "Organisation access denied.");
  assert.equal(h.calls.length, 1);
});

test("requires organisation membership", async () => {
  const h = createHarness({ membership: null });

  await runMiddleware(h);

  assert.equal(h.res.statusCode, 403);
  assert.equal(h.res.body.error, "Organisation membership required.");
  assert.equal(h.calls.some(([name]) => name === "workspace"), false);
});

test("rejects a workspace outside the requested organisation", async () => {
  const h = createHarness({ workspace: null });

  await runMiddleware(h);

  assert.equal(h.res.statusCode, 403);
  assert.equal(h.res.body.error, "Workspace access denied.");

  const workspaceCall = h.calls.find(([name]) => name === "workspace");
  assert.deepEqual(workspaceCall[1].where, {
    id: "workspace-1",
    organizationId: "org-1",
    isActive: true,
  });
});

test("requires workspace membership even when an organisation role exists", async () => {
  const h = createHarness({
    workspaceMembership: null,
    assignments: [assignment(null)],
  });

  await runMiddleware(h);

  assert.equal(h.res.statusCode, 403);
  assert.equal(h.res.body.error, "Workspace membership required.");
  assert.equal(h.calls.some(([name]) => name === "userRole"), false);
});

test("denies users without the requested governance permission", async () => {
  const h = createHarness({ assignments: [] });

  await runMiddleware(h);

  assert.equal(h.res.statusCode, 403);
  assert.equal(h.res.body.error, "Document governance permission denied.");
  assert.equal(h.nextCalled, false);
});

test("accepts an organisation-level permission after workspace membership checks", async () => {
  const h = createHarness({ assignments: [assignment(null)] });

  await runMiddleware(h);

  assert.equal(h.nextCalled, true);
  assert.equal(h.nextError, null);
  assert.equal(h.req.organizationId, "org-1");
  assert.equal(h.req.workspaceId, "workspace-1");
});

test("accepts a permission assigned specifically to the active workspace", async () => {
  const h = createHarness({
    assignments: [assignment("workspace-1")],
  });

  await runMiddleware(h);

  assert.equal(h.nextCalled, true);
  assert.equal(h.req.organizationId, "org-1");
  assert.equal(h.req.workspaceId, "workspace-1");

  const roleCall = h.calls.find(([name]) => name === "userRole");
  assert.deepEqual(roleCall[1].where.OR, [
    { workspaceId: null },
    { workspaceId: "workspace-1" },
  ]);
});

test("forwards unexpected database errors to Express", async () => {
  const h = createHarness();
  const failure = new Error("database unavailable");
  h.db.organization.findFirst = async () => {
    throw failure;
  };

  await runMiddleware(h);

  assert.equal(h.nextCalled, true);
  assert.equal(h.nextError, failure);
});