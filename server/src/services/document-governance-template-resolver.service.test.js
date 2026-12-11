import test from "node:test";
import assert from "node:assert/strict";

import {
  resolveDocumentGovernanceStageApprover,
  DocumentGovernanceApproverResolutionError,
} from "./document-governance-template-resolver.service.js";

const organizationId = "org-1";
const workspaceId = "workspace-1";
const roleId = "role-reviewer";

const activeOrganization = { id: organizationId, isActive: true };
const activeWorkspace = {
  id: workspaceId,
  organizationId,
  isActive: true,
};

const assignment = {
  id: "assignment-1",
  userId: "user-1",
  user: {
    id: "user-1",
    email: "reviewer@example.test",
    firstName: "Review",
    lastName: "Person",
  },
};

function makePrisma({
  organization = activeOrganization,
  workspace = activeWorkspace,
  assignments = [assignment],
} = {}) {
  const calls = {};

  return {
    calls,
    organization: {
      async findUnique(args) {
        calls.organization = args;
        return organization;
      },
    },
    workspace: {
      async findUnique(args) {
        calls.workspace = args;
        return workspace;
      },
    },
    userRole: {
      async findMany(args) {
        calls.userRole = args;
        return assignments;
      },
    },
  };
}

async function expectCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof DocumentGovernanceApproverResolutionError);
    assert.equal(error.code, code);
    return true;
  });
}

test("resolves one active organisation-scoped approver", async () => {
  const prisma = makePrisma();

  const result = await resolveDocumentGovernanceStageApprover({
    organizationId,
    stage: {
      approverRoleId: roleId,
      approverScope: "ORGANIZATION",
    },
    prismaClient: prisma,
  });

  assert.equal(result.userId, "user-1");
  assert.equal(result.roleAssignmentId, "assignment-1");
  assert.equal(result.scope, "ORGANIZATION");
  assert.equal(prisma.calls.userRole.where.workspaceId, null);
  assert.equal(
    prisma.calls.userRole.where.user.is.isActive,
    true
  );
  assert.equal(
    prisma.calls.userRole.where.user.is.organizationMemberships.some.organizationId,
    organizationId
  );
  assert.equal(prisma.calls.workspace, undefined);
});

test("resolves one active workspace-scoped approver", async () => {
  const prisma = makePrisma();

  const result = await resolveDocumentGovernanceStageApprover({
    organizationId,
    workspaceId,
    stage: {
      approverRoleId: roleId,
      approverScope: "WORKSPACE",
    },
    prismaClient: prisma,
  });

  assert.equal(result.userId, "user-1");
  assert.equal(result.scope, "WORKSPACE");
  assert.equal(prisma.calls.userRole.where.workspaceId, workspaceId);
  assert.equal(
    prisma.calls.userRole.where.user.is.workspaceMemberships.some.workspaceId,
    workspaceId
  );
});

test("rejects an inactive organisation", async () => {
  const prisma = makePrisma({
    organization: { id: organizationId, isActive: false },
  });

  await expectCode(
    resolveDocumentGovernanceStageApprover({
      organizationId,
      stage: {
        approverRoleId: roleId,
        approverScope: "ORGANIZATION",
      },
      prismaClient: prisma,
    }),
    "ORGANIZATION_UNAVAILABLE"
  );

  assert.equal(prisma.calls.userRole, undefined);
});

test("rejects an inactive workspace", async () => {
  const prisma = makePrisma({
    workspace: { ...activeWorkspace, isActive: false },
  });

  await expectCode(
    resolveDocumentGovernanceStageApprover({
      organizationId,
      workspaceId,
      stage: {
        approverRoleId: roleId,
        approverScope: "WORKSPACE",
      },
      prismaClient: prisma,
    }),
    "WORKSPACE_UNAVAILABLE"
  );

  assert.equal(prisma.calls.userRole, undefined);
});

test("rejects a workspace belonging to another organisation", async () => {
  const prisma = makePrisma({
    workspace: {
      ...activeWorkspace,
      organizationId: "another-org",
    },
  });

  await expectCode(
    resolveDocumentGovernanceStageApprover({
      organizationId,
      workspaceId,
      stage: {
        approverRoleId: roleId,
        approverScope: "WORKSPACE",
      },
      prismaClient: prisma,
    }),
    "WORKSPACE_UNAVAILABLE"
  );
});

test("rejects workspace scope without a workspace ID", async () => {
  const prisma = makePrisma();

  await expectCode(
    resolveDocumentGovernanceStageApprover({
      organizationId,
      stage: {
        approverRoleId: roleId,
        approverScope: "WORKSPACE",
      },
      prismaClient: prisma,
    }),
    "INVALID_INPUT"
  );

  assert.equal(prisma.calls.userRole, undefined);
});

test("rejects when no eligible role assignment exists", async () => {
  const prisma = makePrisma({ assignments: [] });

  await expectCode(
    resolveDocumentGovernanceStageApprover({
      organizationId,
      stage: {
        approverRoleId: roleId,
        approverScope: "ORGANIZATION",
      },
      prismaClient: prisma,
    }),
    "APPROVER_NOT_FOUND"
  );
});

test("rejects multiple eligible role assignments rather than choosing arbitrarily", async () => {
  const prisma = makePrisma({
    assignments: [
      assignment,
      {
        ...assignment,
        id: "assignment-2",
        userId: "user-2",
        user: { ...assignment.user, id: "user-2" },
      },
    ],
  });

  await expectCode(
    resolveDocumentGovernanceStageApprover({
      organizationId,
      stage: {
        approverRoleId: roleId,
        approverScope: "ORGANIZATION",
      },
      prismaClient: prisma,
    }),
    "APPROVER_AMBIGUOUS"
  );
});

test("rejects an assignment with inconsistent user identity", async () => {
  const prisma = makePrisma({
    assignments: [
      {
        ...assignment,
        user: { ...assignment.user, id: "different-user" },
      },
    ],
  });

  await expectCode(
    resolveDocumentGovernanceStageApprover({
      organizationId,
      stage: {
        approverRoleId: roleId,
        approverScope: "ORGANIZATION",
      },
      prismaClient: prisma,
    }),
    "APPROVER_INVALID"
  );
});

test("rejects an unsupported scope", async () => {
  const prisma = makePrisma();

  await expectCode(
    resolveDocumentGovernanceStageApprover({
      organizationId,
      stage: {
        approverRoleId: roleId,
        approverScope: "ANY",
      },
      prismaClient: prisma,
    }),
    "INVALID_SCOPE"
  );

  assert.equal(prisma.calls.organization, undefined);
});