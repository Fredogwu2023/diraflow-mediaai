import test from "node:test";
import assert from "node:assert/strict";

import {
  createDocumentGovernanceTemplate,
  createDocumentGovernanceTemplateVersion,
  DocumentGovernanceTemplateError,
} from "./document-governance-template.service.js";

function createMockPrisma(overrides = {}) {
  const tx = {
    organization: {
      findUnique: async () => ({ id: "org-1", isActive: true }),
    },
    user: {
      findUnique: async () => ({ id: "user-1", isActive: true }),
    },
    organizationMember: {
      findUnique: async () => ({ id: "membership-1" }),
    },
    role: {
      findMany: async ({ where }) =>
        where.id.in.map((id) => ({ id })),
    },
    documentGovernanceTemplate: {
      create: async (args) => ({ id: "template-1", ...args }),
      findFirst: async () => ({ id: "template-1" }),
    },
    documentGovernanceTemplateVersion: {
      findFirst: async () => ({ versionNumber: 2 }),
      create: async (args) => ({ id: "version-3", ...args }),
    },
    ...overrides,
  };

  const prismaClient = {
    $transaction: async (callback, options) => {
      prismaClient.transactionOptions = options;
      return callback(tx);
    },
    transactionOptions: null,
  };

  return { prismaClient, tx };
}

const validStages = [
  {
    stageOrder: 1,
    name: "Department Review",
    approverRoleId: "role-reviewer",
    approverScope: "WORKSPACE",
  },
  {
    stageOrder: 2,
    name: "Executive Approval",
    approverRoleId: "role-admin",
    approverScope: "ORGANIZATION",
  },
];

const validCreateInput = {
  organizationId: "org-1",
  createdById: "user-1",
  name: "Actor Contract Approval",
  description: "Approval template for actor contracts.",
  profile: "ACTOR_CONTRACT",
  changeNote: "Initial version",
  stages: validStages,
};

test("creates an organisation-owned template with immutable version 1", async () => {
  const { prismaClient } = createMockPrisma();

  const result = await createDocumentGovernanceTemplate({
    ...validCreateInput,
    prismaClient,
  });

  assert.equal(result.id, "template-1");
  assert.equal(result.data.organizationId, "org-1");
  assert.equal(result.data.createdById, "user-1");
  assert.equal(result.data.name, "Actor Contract Approval");
  assert.equal(result.data.profile, "ACTOR_CONTRACT");

  const initialVersion = result.data.versions.create;
  assert.equal(initialVersion.versionNumber, 1);
  assert.equal(initialVersion.stages.create.length, 2);
  assert.equal(initialVersion.stages.create[0].stageOrder, 1);
  assert.equal(initialVersion.stages.create[1].stageOrder, 2);

  assert.equal(prismaClient.transactionOptions.isolationLevel, "Serializable");
});

test("does not resolve workspace approvers during template creation", async () => {
  let userRoleQueried = false;

  const { prismaClient } = createMockPrisma({
    userRole: {
      findMany: async () => {
        userRoleQueried = true;
        return [];
      },
    },
  });

  await createDocumentGovernanceTemplate({
    ...validCreateInput,
    prismaClient,
  });

  assert.equal(userRoleQueried, false);
});

test("rejects a creator who is not an organisation member", async () => {
  const { prismaClient } = createMockPrisma({
    organizationMember: {
      findUnique: async () => null,
    },
  });

  await assert.rejects(
    createDocumentGovernanceTemplate({
      ...validCreateInput,
      prismaClient,
    }),
    (error) =>
      error instanceof DocumentGovernanceTemplateError &&
      error.code === "CREATOR_NOT_MEMBER"
  );
});

test("rejects an inactive organisation", async () => {
  const { prismaClient } = createMockPrisma({
    organization: {
      findUnique: async () => ({ id: "org-1", isActive: false }),
    },
  });

  await assert.rejects(
    createDocumentGovernanceTemplate({
      ...validCreateInput,
      prismaClient,
    }),
    (error) => error.code === "ORGANIZATION_UNAVAILABLE"
  );
});

test("rejects an unknown approver role", async () => {
  const { prismaClient } = createMockPrisma({
    role: {
      findMany: async () => [{ id: "role-reviewer" }],
    },
  });

  await assert.rejects(
    createDocumentGovernanceTemplate({
      ...validCreateInput,
      prismaClient,
    }),
    (error) => error.code === "APPROVER_ROLE_NOT_FOUND"
  );
});

test("rejects non-contiguous stage ordering before database access", async () => {
  let transactionStarted = false;
  const { prismaClient } = createMockPrisma();

  prismaClient.$transaction = async () => {
    transactionStarted = true;
  };

  await assert.rejects(
    createDocumentGovernanceTemplate({
      ...validCreateInput,
      stages: [
        { ...validStages[0], stageOrder: 2 },
        { ...validStages[1], stageOrder: 3 },
      ],
      prismaClient,
    }),
    (error) => error.code === "INVALID_STAGE_ORDER"
  );

  assert.equal(transactionStarted, false);
});

test("creates a new immutable version without changing earlier versions", async () => {
  const { prismaClient, tx } = createMockPrisma();

  let createArgs;

  tx.documentGovernanceTemplateVersion.create = async (args) => {
    createArgs = args;
    return { id: "version-3", ...args };
  };

  const result = await createDocumentGovernanceTemplateVersion({
    organizationId: "org-1",
    templateId: "template-1",
    createdById: "user-1",
    changeNote: "Added executive review",
    stages: validStages,
    prismaClient,
  });

  assert.equal(result.id, "version-3");
  assert.equal(createArgs.data.templateId, "template-1");
  assert.equal(createArgs.data.versionNumber, 3);
  assert.equal(createArgs.data.changeNote, "Added executive review");
  assert.equal(createArgs.data.stages.create.length, 2);

  assert.equal(
    Object.hasOwn(tx.documentGovernanceTemplate, "update"),
    false
  );
});

test("does not create a version for an inactive or foreign template", async () => {
  const { prismaClient, tx } = createMockPrisma({
    documentGovernanceTemplate: {
      findFirst: async () => null,
    },
  });

  let versionCreated = false;

  tx.documentGovernanceTemplateVersion.create = async () => {
    versionCreated = true;
  };

  await assert.rejects(
    createDocumentGovernanceTemplateVersion({
      organizationId: "org-1",
      templateId: "foreign-template",
      createdById: "user-1",
      stages: validStages,
      prismaClient,
    }),
    (error) => error.code === "TEMPLATE_UNAVAILABLE"
  );

  assert.equal(versionCreated, false);
});

test("rejects unsupported template profiles", async () => {
  const { prismaClient } = createMockPrisma();

  await assert.rejects(
    createDocumentGovernanceTemplate({
      ...validCreateInput,
      profile: "UNSUPPORTED",
      prismaClient,
    }),
    (error) => error.code === "INVALID_PROFILE"
  );
});