import test from "node:test";
import assert from "node:assert/strict";
import { createRequireProductionApprovalAuthority } from "./production-approval.middleware.js";

function createDb(options = {}) {
  return {
    organization: {
      findFirst: async (query) => {
        options.onOrganizationQuery?.(query);
        return options.organization === undefined
          ? { businessOwnerUserId: "user-1" }
          : options.organization;
      },
    },
    userRole: {
      findMany: async (query) => {
        options.onRoleQuery?.(query);
        return options.assignments ?? [];
      },
    },
  };
}

function createRequest(overrides = {}) {
  return {
    organizationId: "org-1",
    workspaceId: "workspace-1",
    user: { id: "user-1" },
    ...overrides,
  };
}

async function invoke(db, req = createRequest()) {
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
  await createRequireProductionApprovalAuthority(db)(req, res, () => {
    nextCalled = true;
  });

  return { res, nextCalled };
}

for (const roleName of [
  "Approver",
  "Organization Manager",
  "Social Media Manager",
]) {
  test(`allows ${roleName} with production approval permission`, async () => {
    const result = await invoke(createDb({
      assignments: [{ role: { name: roleName } }],
    }));

    assert.equal(result.res.statusCode, 200);
    assert.equal(result.nextCalled, true);
  });
}

test("allows the registered Business Owner with Organization Admin authority", async () => {
  const result = await invoke(createDb({
    assignments: [{
      isOrganizationAdmin: true,
      role: { name: "Organization Admin" },
    }],
  }));

  assert.equal(result.res.statusCode, 200);
  assert.equal(result.nextCalled, true);
});

test("denies an Organization Admin who is not the registered Business Owner", async () => {
  const result = await invoke(createDb({
    organization: { businessOwnerUserId: "different-user" },
    assignments: [{
      isOrganizationAdmin: true,
      role: { name: "Organization Admin" },
    }],
  }));

  assert.equal(result.res.statusCode, 403);
  assert.equal(result.nextCalled, false);
});

test("denies an Organization Admin assignment without admin authority", async () => {
  const result = await invoke(createDb({
    assignments: [{
      isOrganizationAdmin: false,
      role: { name: "Organization Admin" },
    }],
  }));

  assert.equal(result.res.statusCode, 403);
  assert.equal(result.nextCalled, false);
});

test("denies Platform Administrator acting alone", async () => {
  const result = await invoke(createDb({
    assignments: [{ role: { name: "Platform Administrator" } }],
  }));

  assert.equal(result.res.statusCode, 403);
  assert.equal(result.nextCalled, false);
});

test("denies users without an eligible role assignment", async () => {
  const result = await invoke(createDb());

  assert.equal(result.res.statusCode, 403);
  assert.equal(result.nextCalled, false);
});

test("denies requests without validated workspace context", async () => {
  const result = await invoke(createDb(), createRequest({ workspaceId: null }));

  assert.equal(result.res.statusCode, 403);
  assert.equal(result.nextCalled, false);
});

test("denies requests when the organisation is inactive or missing", async () => {
  const result = await invoke(createDb({ organization: null }));

  assert.equal(result.res.statusCode, 403);
  assert.equal(result.nextCalled, false);
});

test("scopes role lookup to the current organisation and workspace", async () => {
  let capturedQuery;

  await invoke(createDb({
    assignments: [{ role: { name: "Approver" } }],
    onRoleQuery: (query) => {
      capturedQuery = query;
    },
  }));

  assert.equal(capturedQuery.where.userId, "user-1");
  assert.deepEqual(capturedQuery.where.OR, [
    { organizationId: "org-1", workspaceId: null },
    { organizationId: "org-1", workspaceId: "workspace-1" },
  ]);
  assert.equal(
    capturedQuery.where.role.permissions.some.permission.name,
    "production.approve"
  );
});

test("returns a controlled server error when the database lookup fails", async () => {
  const db = createDb();
  db.organization.findFirst = async () => {
    throw new Error("database unavailable");
  };

  const result = await invoke(db);

  assert.equal(result.res.statusCode, 500);
  assert.equal(result.res.body.error, "Production approval authorization failed.");
  assert.equal(result.nextCalled, false);
});