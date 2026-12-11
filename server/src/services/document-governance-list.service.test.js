import test from "node:test";
import assert from "node:assert/strict";
import {
  listDocumentGovernanceWorkflows,
} from "./document-governance-list.service.js";

test("requires organisation and workspace context", async () => {
  let called = false;

  await assert.rejects(
    () => listDocumentGovernanceWorkflows({
      organizationId: "org-1",
      prismaClient: {
        documentGovernanceWorkflow: {
          findMany: async () => {
            called = true;
            return [];
          },
        },
      },
    }),
    (error) => error.statusCode === 400
  );

  assert.equal(called, false);
});

test("lists only the exact organisation and workspace", async () => {
  let query;

  const result = await listDocumentGovernanceWorkflows({
    organizationId: "org-1",
    workspaceId: "workspace-1",
    prismaClient: {
      documentGovernanceWorkflow: {
        findMany: async (args) => {
          query = args;
          return [{ id: "workflow-1" }];
        },
      },
    },
  });

  assert.deepEqual(query.where, {
    organizationId: "org-1",
    workspaceId: "workspace-1",
  });
  assert.deepEqual(result, [{ id: "workflow-1" }]);
});

test("limits results and orders newest workflows first", async () => {
  let query;

  await listDocumentGovernanceWorkflows({
    organizationId: "org-1",
    workspaceId: "workspace-1",
    prismaClient: {
      documentGovernanceWorkflow: {
        findMany: async (args) => {
          query = args;
          return [];
        },
      },
    },
  });

  assert.equal(query.take, 100);
  assert.deepEqual(query.orderBy, [
    { createdAt: "desc" },
    { id: "desc" },
  ]);
});

test("returns stage decisions but excludes private signature and document storage keys", async () => {
  let query;

  await listDocumentGovernanceWorkflows({
    organizationId: "org-1",
    workspaceId: "workspace-1",
    prismaClient: {
      documentGovernanceWorkflow: {
        findMany: async (args) => {
          query = args;
          return [];
        },
      },
    },
  });

  const workflowFields = query.select;
  const stageFields = workflowFields.stages.select;
  const actionFields = stageFields.actions.select;

  assert.equal(workflowFields.reference, true);
  assert.equal(workflowFields.profile, true);
  assert.equal(workflowFields.stages.orderBy.stageOrder, "asc");
  assert.equal(stageFields.assignedUserId, true);
  assert.equal(actionFields.decision, true);
  assert.equal(actionFields.reason, true);
  assert.equal(actionFields.signedAt, true);

  for (const forbidden of [
    "storageKey",
    "signatureStorageKey",
    "signatureSha256",
    "signatureImageSizeBytes",
    "signaturePlacement",
  ]) {
    assert.equal(
      Object.hasOwn(workflowFields, forbidden) ||
      Object.hasOwn(stageFields, forbidden) ||
      Object.hasOwn(actionFields, forbidden),
      false,
      `${forbidden} must not be selected`
    );
  }
});

test("forwards database failures to the caller", async () => {
  const failure = new Error("database unavailable");

  await assert.rejects(
    () => listDocumentGovernanceWorkflows({
      organizationId: "org-1",
      workspaceId: "workspace-1",
      prismaClient: {
        documentGovernanceWorkflow: {
          findMany: async () => {
            throw failure;
          },
        },
      },
    }),
    (error) => error === failure
  );
});