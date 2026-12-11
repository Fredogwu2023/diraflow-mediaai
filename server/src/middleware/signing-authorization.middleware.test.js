import test from "node:test";
import assert from "node:assert/strict";
import { createRequireSigningPermission } from "./signing-authorization.middleware.js";

function createDb(options = {}) {
  return {
    organization: {
      findFirst: async () => options.organization === undefined
        ? { id: "org-1" }
        : options.organization,
    },
    organizationMember: {
      findFirst: async () => options.organizationMember === undefined
        ? { id: "org-member-1" }
        : options.organizationMember,
    },
    workspace: {
      findFirst: async () => options.workspace === undefined
        ? { id: "workspace-1" }
        : options.workspace,
    },
    workspaceMember: {
      findFirst: async () => options.workspaceMember === undefined
        ? { id: "workspace-member-1" }
        : options.workspaceMember,
    },
    userRole: {
      findMany: async (query) => {
        options.onRoleQuery?.(query);

        return options.assignments ?? [
          {
            workspaceId: null,
            isOrganizationAdmin: true,
            role: {
              name: "Organization Admin",
              permissions: [
                { permission: { name: "signing.envelopes.create" } },
              ],
            },
          },
        ];
      },
    },
  };
}

function createRequest(user = { id: "user-1" }, workspace = "workspace-1") {
  const headers = {
    "x-organization-id": "org-1",
  };

  if (workspace) {
    headers["x-workspace-id"] = workspace;
  }

  return { user, headers };
}

async function invoke(
  permission,
  db,
  req = createRequest(),
  { organizationAdminOnly = true } = {}
) {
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
  let nextError = null;

  const middleware = createRequireSigningPermission(
    permission,
    { organizationAdminOnly },
    db
  );

  await middleware(req, res, (error) => {
    if (error) {
      nextError = error;
      return;
    }

    nextCalled = true;
  });

  return { req, res, nextCalled, nextError };
}

test("rejects requests without an authenticated user", async () => {
  const result = await invoke(
    "signing.envelopes.create",
    createDb(),
    createRequest(null)
  );

  assert.equal(result.res.statusCode, 401);
  assert.equal(result.nextCalled, false);
});

test("requires organisation context", async () => {
  const req = createRequest();
  delete req.headers["x-organization-id"];

  const result = await invoke(
    "signing.envelopes.create",
    createDb(),
    req
  );

  assert.equal(result.res.statusCode, 400);
  assert.equal(result.nextCalled, false);
});

test("rejects an inactive or unavailable organisation", async () => {
  const result = await invoke(
    "signing.envelopes.create",
    createDb({ organization: null })
  );

  assert.equal(result.res.statusCode, 403);
  assert.equal(result.nextCalled, false);
});

test("requires organisation membership", async () => {
  const result = await invoke(
    "signing.envelopes.create",
    createDb({ organizationMember: null })
  );

  assert.equal(result.res.statusCode, 403);
  assert.equal(result.nextCalled, false);
});

test("rejects an inactive or unavailable workspace", async () => {
  const result = await invoke(
    "signing.envelopes.create",
    createDb({ workspace: null })
  );

  assert.equal(result.res.statusCode, 403);
  assert.equal(result.nextCalled, false);
});

test("requires workspace membership when workspace context is supplied", async () => {
  const result = await invoke(
    "signing.envelopes.create",
    createDb({ workspaceMember: null })
  );

  assert.equal(result.res.statusCode, 403);
  assert.equal(result.nextCalled, false);
});

test("allows an organisation Admin to create an envelope in a workspace", async () => {
  const result = await invoke(
    "signing.envelopes.create",
    createDb()
  );

  assert.equal(result.res.statusCode, 200);
  assert.equal(result.nextCalled, true);
  assert.equal(result.req.organizationId, "org-1");
  assert.equal(result.req.workspaceId, "workspace-1");
});

test("allows an organisation Admin to create an envelope without workspace context", async () => {
  const result = await invoke(
    "signing.envelopes.create",
    createDb(),
    createRequest({ id: "user-1" }, null)
  );

  assert.equal(result.res.statusCode, 200);
  assert.equal(result.nextCalled, true);
  assert.equal(result.req.organizationId, "org-1");
  assert.equal(result.req.workspaceId, null);
});

test("does not allow an organisation Manager to create envelopes", async () => {
  const db = createDb({
    assignments: [
      {
        workspaceId: null,
        isOrganizationAdmin: false,
        role: {
          name: "Organization Manager",
          permissions: [
            { permission: { name: "signing.envelopes.create" } },
          ],
        },
      },
    ],
  });

  const result = await invoke("signing.envelopes.create", db);

  assert.equal(result.res.statusCode, 403);
  assert.equal(result.nextCalled, false);
});

test("does not allow a platform administrator to bypass organisation membership", async () => {
  const result = await invoke(
    "signing.envelopes.create",
    createDb({
      organizationMember: null,
    }),
    createRequest({ id: "platform-user-1" })
  );

  assert.equal(result.res.statusCode, 403);
  assert.equal(result.nextCalled, false);
});

test("allows a workspace role with an explicitly requested non-admin signing permission", async () => {
  const db = createDb({
    assignments: [
      {
        workspaceId: "workspace-1",
        isOrganizationAdmin: false,
        role: {
          name: "Signing Operator",
          permissions: [
            { permission: { name: "signing.documents.read" } },
          ],
        },
      },
    ],
  });

  const result = await invoke(
    "signing.documents.read",
    db,
    createRequest(),
    { organizationAdminOnly: false }
  );

  assert.equal(result.res.statusCode, 200);
  assert.equal(result.nextCalled, true);
});

test("does not allow a workspace role to create organisation-level envelopes", async () => {
  const db = createDb({
    assignments: [
      {
        workspaceId: "workspace-1",
        isOrganizationAdmin: false,
        role: {
          name: "Signing Operator",
          permissions: [
            { permission: { name: "signing.envelopes.create" } },
          ],
        },
      },
    ],
  });

  const result = await invoke("signing.envelopes.create", db);

  assert.equal(result.res.statusCode, 403);
  assert.equal(result.nextCalled, false);
});

test("limits role lookup to organisation-wide and requested-workspace assignments", async () => {
  let capturedQuery;

  const result = await invoke(
    "signing.envelopes.create",
    createDb({
      onRoleQuery: (query) => {
        capturedQuery = query;
      },
    })
  );

  assert.equal(result.nextCalled, true);
  assert.deepEqual(capturedQuery.where.OR, [
    { workspaceId: null },
    { workspaceId: "workspace-1" },
  ]);
});

test("limits role lookup to organisation-wide assignments when workspace is omitted", async () => {
  let capturedQuery;

  const result = await invoke(
    "signing.envelopes.create",
    createDb({
      onRoleQuery: (query) => {
        capturedQuery = query;
      },
    }),
    createRequest({ id: "user-1" }, null)
  );

  assert.equal(result.nextCalled, true);
  assert.deepEqual(capturedQuery.where.OR, [
    { workspaceId: null },
  ]);
});

test("forwards database errors to Express error handling", async () => {
  const expectedError = new Error("Database unavailable");
  const db = createDb({
    organization: null,
  });
  db.organization.findFirst = async () => {
    throw expectedError;
  };

  const result = await invoke("signing.envelopes.create", db);

  assert.equal(result.nextCalled, false);
  assert.equal(result.nextError, expectedError);
});
