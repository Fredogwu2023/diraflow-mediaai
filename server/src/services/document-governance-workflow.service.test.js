import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  createDocumentGovernanceWorkflow,
  DocumentGovernanceWorkflowError
} from "./document-governance-workflow.service.js";

const tempDirectory = mkdtempSync(path.join(os.tmpdir(), "dg-workflow-test-"));
const pdfPath = path.join(tempDirectory, "actor-contract.pdf");
const pdfBuffer = Buffer.from("%PDF-1.7\n% governance test PDF\n");
writeFileSync(pdfPath, pdfBuffer);

const documentSha256 = createHash("sha256").update(pdfBuffer).digest("hex");

const document = {
  path: pdfPath,
  originalname: "actor-contract.pdf",
  mimetype: "application/pdf",
  size: pdfBuffer.length
};

const storageCalls = {
  uploads: [],
  verifications: [],
  deletions: []
};

const storageClient = {
  uploadStoredFile: async (args) => storageCalls.uploads.push(args),
  verifyStoredObject: async (args) => storageCalls.verifications.push(args),
  deleteStoredObject: async (args) => storageCalls.deletions.push(args)
};

after(() => rmSync(tempDirectory, { recursive: true, force: true }));

const baseInput = {
  organizationId: "org-1",
  workspaceId: "workspace-1",
  createdById: "creator-1",
  templateVersionId: "template-version-1",
  title: "Production contract",
  description: "Contract review",
  sourceModule: "actors",
  sourceRecordType: "ActorContract",
  sourceRecordId: "contract-1",
  document,
  storageClient
};

function makePrisma({
  profile = "GENERAL",
  stages = [
    {
      id: "template-stage-1",
      stageOrder: 1,
      name: "Management review",
      approverRoleId: "role-1",
      approverScope: "WORKSPACE"
    },
    {
      id: "template-stage-2",
      stageOrder: 2,
      name: "Executive approval",
      approverRoleId: "role-2",
      approverScope: "ORGANIZATION"
    }
  ],
  actor = null
} = {}) {
  const calls = {
    approverCalls: [],
    createArgs: null
  };

  const tx = {
    organization: {
      findUnique: async () => ({ id: "org-1", isActive: true })
    },
    user: {
      findUnique: async () => ({ id: "creator-1", isActive: true })
    },
    organizationMember: {
      findFirst: async () => ({ id: "org-member-1" })
    },
    workspace: {
      findUnique: async () => ({
        id: "workspace-1",
        organizationId: "org-1",
        isActive: true
      })
    },
    workspaceMember: {
      findFirst: async () => ({ id: "workspace-member-1" })
    },
    documentGovernanceTemplateVersion: {
      findUnique: async () => ({
        id: "template-version-1",
        template: {
          id: "template-1",
          organizationId: "org-1",
          profile,
          isActive: true
        },
        stages
      })
    },
    actor: {
      findUnique: async () => actor
    },
    documentGovernanceWorkflow: {
      create: async (args) => {
        calls.createArgs = args;
        return {
          id: "workflow-1",
          reference: args.data.reference,
          organizationId: args.data.organizationId,
          workspaceId: args.data.workspaceId,
          actorId: args.data.actorId,
          templateVersionId: args.data.templateVersionId,
          profile: args.data.profile,
          status: args.data.status,
          currentStageOrder: args.data.currentStageOrder,
          stages: args.data.stages.create.map((stage, index) => ({
            id: `workflow-stage-${index + 1}`,
            ...stage
          })),
          versions: [
            {
              id: "version-1",
              versionNumber: 1,
              filename: "actor-contract.pdf",
              mimeType: "application/pdf",
              sizeBytes: BigInt(document.size),
              sha256: documentSha256,
              isApprovalCopy: false
            }
          ]
        };
      }
    }
  };

  const prismaClient = {
    $transaction: async (callback, options) => {
      calls.transactionOptions = options;
      return callback(tx);
    }
  };

  const approverResolver = async (args) => {
    calls.approverCalls.push(args);
    return {
      userId: `approver-${args.stage.stageOrder}`,
      roleAssignmentId: `assignment-${args.stage.stageOrder}`,
      scope: args.stage.approverScope
    };
  };

  return { prismaClient, approverResolver, calls };
}

test("creates a workflow pinned to the exact immutable template version", async () => {
  const mock = makePrisma();

  const result = await createDocumentGovernanceWorkflow({
    ...baseInput,
    prismaClient: mock.prismaClient,
    approverResolver: mock.approverResolver
  });

  assert.equal(result.id, "workflow-1");
  assert.equal(result.templateVersionId, "template-version-1");
  assert.equal(result.profile, "GENERAL");
  assert.equal(result.status, "IN_REVIEW");
  assert.equal(result.currentStageOrder, 1);

  const data = mock.calls.createArgs.data;

  assert.equal(data.templateVersionId, "template-version-1");
  assert.equal(data.status, "IN_REVIEW");
  assert.equal(data.stages.create.length, 2);
  assert.equal(data.stages.create[0].assignedUserId, "approver-1");
  assert.equal(data.stages.create[0].status, "ACTIVE");
  assert.ok(data.stages.create[0].activatedAt instanceof Date);
  assert.equal(data.stages.create[1].assignedUserId, "approver-2");
  assert.equal(data.stages.create[1].status, "PENDING");
  assert.equal(data.stages.create[1].activatedAt, null);

  assert.equal(data.versions.create.versionNumber, 1);
  assert.match(
    data.versions.create.storageKey,
    /^org\/org-1\/document-governance\/sources\//
  );
  assert.equal(data.versions.create.sha256, documentSha256);
  assert.equal(storageCalls.uploads.length, 1);
  assert.equal(storageCalls.verifications.length, 1);
  assert.equal(storageCalls.verifications[0].expectedChecksum, documentSha256);
  assert.equal(storageCalls.verifications[0].expectedSize, document.size);
  assert.equal(storageCalls.deletions.length, 0);
  assert.equal(data.versions.create.isApprovalCopy, false);

  assert.equal(data.events.create.eventType, "WORKFLOW_CREATED");
  assert.equal(data.events.create.actorUserId, "creator-1");
  assert.equal(mock.calls.approverCalls.length, 2);
  assert.equal(mock.calls.transactionOptions.isolationLevel, "Serializable");
});

test("resolves workspace and organisation approvers using their configured scopes", async () => {
  const mock = makePrisma();

  await createDocumentGovernanceWorkflow({
    ...baseInput,
    prismaClient: mock.prismaClient,
    approverResolver: mock.approverResolver
  });

  assert.equal(mock.calls.approverCalls[0].workspaceId, "workspace-1");
  assert.equal(
    mock.calls.approverCalls[0].stage.approverScope,
    "WORKSPACE"
  );

  assert.equal(mock.calls.approverCalls[1].workspaceId, "workspace-1");
  assert.equal(
    mock.calls.approverCalls[1].stage.approverScope,
    "ORGANIZATION"
  );
});

test("rejects a workspace-scoped approver when creating an organisation-level workflow", async () => {
  const stages = [
    {
      id: "template-stage-1",
      stageOrder: 1,
      name: "Workspace review",
      approverRoleId: "role-1",
      approverScope: "WORKSPACE"
    }
  ];

  const mock = makePrisma({ stages });

  await assert.rejects(
    createDocumentGovernanceWorkflow({
      ...baseInput,
      workspaceId: null,
      prismaClient: mock.prismaClient,
      approverResolver: async ({ workspaceId }) => {
        assert.equal(workspaceId, null);
        throw new Error("WORKSPACE_ID_REQUIRED");
      }
    }),
    (error) => {
      assert.equal(error.message, "WORKSPACE_ID_REQUIRED");
      return true;
    }
  );
  assert.equal(mock.calls.createArgs, null);
});

test("rejects Actor contract template without an Actor", async () => {
  const mock = makePrisma({ profile: "ACTOR_CONTRACT" });

  await assert.rejects(
    createDocumentGovernanceWorkflow({
      ...baseInput,
      prismaClient: mock.prismaClient,
      approverResolver: mock.approverResolver
    }),
    (error) => {
      assert.ok(error instanceof DocumentGovernanceWorkflowError);
      assert.equal(error.code, "INVALID_ACTOR_CASE");
      return true;
    }
  );

  assert.equal(mock.calls.createArgs, null);
  assert.equal(mock.calls.approverCalls.length, 0);
});

test("creates Actor case details only for an active Actor in the same workspace", async () => {
  const mock = makePrisma({
    profile: "ACTOR_CONTRACT",
    actor: {
      id: "actor-1",
      organizationId: "org-1",
      workspaceId: "workspace-1",
      isActive: true
    },
    stages: [
      {
        id: "template-stage-1",
        stageOrder: 1,
        name: "Actor review",
        approverRoleId: "role-1",
        approverScope: "WORKSPACE"
      }
    ]
  });

  const result = await createDocumentGovernanceWorkflow({
    ...baseInput,
    actorId: "actor-1",
    actorCase: {
      representativeName: "Authorised Representative",
      representativeEmail: "representative@example.com",
      representativeRelationship: "Legal representative",
      productionRightsScope: "Film and promotional production rights",
      assetPreservationRequirements: "Preserve original voice and image assets"
    },
    prismaClient: mock.prismaClient,
    approverResolver: mock.approverResolver
  });

  assert.equal(result.actorId, "actor-1");

  const data = mock.calls.createArgs.data;
  const actorCase = data.actorCase.create;

  assert.equal(data.profile, "ACTOR_CONTRACT");
  assert.equal(actorCase.representativeName, "Authorised Representative");
  assert.equal(actorCase.representativeEmail, "representative@example.com");
  assert.equal(actorCase.actorApprovalRequired, true);
});

test("rejects an Actor belonging to a different workspace", async () => {
  const mock = makePrisma({
    profile: "ACTOR_CONTRACT",
    actor: {
      id: "actor-1",
      organizationId: "org-1",
      workspaceId: "another-workspace",
      isActive: true
    }
  });

  await assert.rejects(
    createDocumentGovernanceWorkflow({
      ...baseInput,
      actorId: "actor-1",
      prismaClient: mock.prismaClient,
      approverResolver: mock.approverResolver
    }),
    (error) => {
      assert.equal(error.code, "ACTOR_UNAVAILABLE");
      return true;
    }
  );

  assert.equal(mock.calls.createArgs, null);
});

test("rejects a non-PDF source before opening a database transaction", async () => {
  const mock = makePrisma();
  let transactionCalled = false;

  mock.prismaClient.$transaction = async () => {
    transactionCalled = true;
    throw new Error("Transaction should not be reached.");
  };

  await assert.rejects(
    createDocumentGovernanceWorkflow({
      ...baseInput,
      document: { ...document, mimetype: "image/png" },
      prismaClient: mock.prismaClient,
      approverResolver: mock.approverResolver
    }),
    (error) => {
      assert.equal(error.code, "INVALID_DOCUMENT");
      return true;
    }
  );

  assert.equal(transactionCalled, false);
});

test("does not create a workflow when the selected template belongs to another organisation", async () => {
  const mock = makePrisma();

  mock.prismaClient.$transaction = async (callback, options) => {
    const tx = {
      organization: {
        findUnique: async () => ({ id: "org-1", isActive: true })
      },
      user: {
        findUnique: async () => ({ id: "creator-1", isActive: true })
      },
      organizationMember: {
        findFirst: async () => ({ id: "member-1" })
      },
      workspace: {
        findUnique: async () => ({
          id: "workspace-1",
          organizationId: "org-1",
          isActive: true
        })
      },
      workspaceMember: {
        findFirst: async () => ({ id: "workspace-member-1" })
      },
      documentGovernanceTemplateVersion: {
        findUnique: async () => ({
          id: "template-version-1",
          template: {
            id: "template-1",
            organizationId: "another-org",
            profile: "GENERAL",
            isActive: true
          },
          stages: [
            {
              id: "stage-1",
              stageOrder: 1,
              name: "Review",
              approverRoleId: "role-1",
              approverScope: "WORKSPACE"
            }
          ]
        })
      }
    };

    return callback(tx);
  };

  await assert.rejects(
    createDocumentGovernanceWorkflow({
      ...baseInput,
      prismaClient: mock.prismaClient,
      approverResolver: mock.approverResolver
    }),
    (error) => {
      assert.equal(error.code, "TEMPLATE_UNAVAILABLE");
      return true;
    }
  );
});


test("cleans up an uploaded source when storage verification fails", async () => {
  const beforeUploads = storageCalls.uploads.length;
  const beforeDeletions = storageCalls.deletions.length;
  const mock = makePrisma();

  await assert.rejects(
    createDocumentGovernanceWorkflow({
      ...baseInput,
      prismaClient: mock.prismaClient,
      approverResolver: mock.approverResolver,
      storageClient: {
        ...storageClient,
        verifyStoredObject: async () => {
          throw new Error("STORAGE_CHECKSUM_MISMATCH");
        }
      }
    }),
    /STORAGE_CHECKSUM_MISMATCH/
  );

  assert.equal(storageCalls.uploads.length, beforeUploads + 1);
  assert.equal(storageCalls.deletions.length, beforeDeletions + 1);
  assert.equal(
    storageCalls.deletions.at(-1).key,
    storageCalls.uploads.at(-1).key
  );
  assert.equal(mock.calls.createArgs, null);
});

test("cleans up the verified source when workflow database creation fails", async () => {
  const beforeUploads = storageCalls.uploads.length;
  const beforeDeletions = storageCalls.deletions.length;
  const mock = makePrisma();

  mock.prismaClient.$transaction = async () => {
    throw new Error("SIMULATED_DATABASE_FAILURE");
  };

  await assert.rejects(
    createDocumentGovernanceWorkflow({
      ...baseInput,
      prismaClient: mock.prismaClient,
      approverResolver: mock.approverResolver
    }),
    /SIMULATED_DATABASE_FAILURE/
  );

  assert.equal(storageCalls.uploads.length, beforeUploads + 1);
  assert.equal(storageCalls.verifications.length >= 1, true);
  assert.equal(storageCalls.deletions.length, beforeDeletions + 1);
  assert.equal(
    storageCalls.deletions.at(-1).key,
    storageCalls.uploads.at(-1).key
  );
});

test("rejects a PDF with an invalid file signature before uploading", async () => {
  const invalidPath = path.join(tempDirectory, "invalid.pdf");
  writeFileSync(invalidPath, Buffer.from("NOT A PDF FILE"));

  const beforeUploads = storageCalls.uploads.length;
  const mock = makePrisma();

  await assert.rejects(
    createDocumentGovernanceWorkflow({
      ...baseInput,
      document: {
        ...document,
        path: invalidPath,
        originalname: "invalid.pdf",
        size: Buffer.byteLength("NOT A PDF FILE")
      },
      prismaClient: mock.prismaClient,
      approverResolver: mock.approverResolver
    }),
    (error) => {
      assert.equal(error.code, "INVALID_DOCUMENT");
      return true;
    }
  );

  assert.equal(storageCalls.uploads.length, beforeUploads);
  assert.equal(mock.calls.createArgs, null);
});


test("cleans up the storage key when upload writes and then throws", async () => {
  const beforeUploads = storageCalls.uploads.length;
  const beforeDeletions = storageCalls.deletions.length;
  const mock = makePrisma();

  await assert.rejects(
    createDocumentGovernanceWorkflow({
      ...baseInput,
      prismaClient: mock.prismaClient,
      approverResolver: mock.approverResolver,
      storageClient: {
        ...storageClient,
        uploadStoredFile: async (args) => {
          storageCalls.uploads.push(args);
          throw new Error("SIMULATED_UPLOAD_INTERRUPTION");
        }
      }
    }),
    /SIMULATED_UPLOAD_INTERRUPTION/
  );

  assert.equal(storageCalls.uploads.length, beforeUploads + 1);
  assert.equal(storageCalls.deletions.length, beforeDeletions + 1);
  assert.equal(
    storageCalls.deletions.at(-1).key,
    storageCalls.uploads.at(-1).key
  );
  assert.equal(mock.calls.createArgs, null);
});

test("validates the approver resolver before uploading the source", async () => {
  const beforeUploads = storageCalls.uploads.length;
  const mock = makePrisma();

  await assert.rejects(
    createDocumentGovernanceWorkflow({
      ...baseInput,
      prismaClient: mock.prismaClient,
      approverResolver: null
    }),
    (error) => {
      assert.equal(error.code, "INVALID_APPROVER_RESOLVER");
      return true;
    }
  );

  assert.equal(storageCalls.uploads.length, beforeUploads);
  assert.equal(mock.calls.createArgs, null);
});


test("reuses the single uploaded source across a P2034 transaction retry", async () => {
  const beforeUploads = storageCalls.uploads.length;
  const beforeVerifications = storageCalls.verifications.length;
  const beforeDeletions = storageCalls.deletions.length;
  const mock = makePrisma();

  let transactionAttempts = 0;

  mock.prismaClient.$transaction = async (callback, options) => {
    transactionAttempts += 1;

    if (transactionAttempts === 1) {
      const conflict = new Error("SIMULATED_SERIALIZATION_CONFLICT");
      conflict.code = "P2034";
      throw conflict;
    }

    mock.calls.transactionOptions = options;
    return callback({
      organization: {
        findUnique: async () => ({ id: "org-1", isActive: true })
      },
      user: {
        findUnique: async () => ({ id: "creator-1", isActive: true })
      },
      organizationMember: {
        findFirst: async () => ({ id: "org-member-1" })
      },
      workspace: {
        findUnique: async () => ({
          id: "workspace-1",
          organizationId: "org-1",
          isActive: true
        })
      },
      workspaceMember: {
        findFirst: async () => ({ id: "workspace-member-1" })
      },
      documentGovernanceTemplateVersion: {
        findUnique: async () => ({
          id: "template-version-1",
          template: {
            id: "template-1",
            organizationId: "org-1",
            profile: "GENERAL",
            isActive: true
          },
          stages: [
            {
              id: "template-stage-1",
              stageOrder: 1,
              name: "Management review",
              approverRoleId: "role-1",
              approverScope: "WORKSPACE"
            },
            {
              id: "template-stage-2",
              stageOrder: 2,
              name: "Executive approval",
              approverRoleId: "role-2",
              approverScope: "ORGANIZATION"
            }
          ]
        })
      },
      actor: {
        findUnique: async () => null
      },
      documentGovernanceWorkflow: {
        create: async (args) => {
          mock.calls.createArgs = args;
          return {
            id: "workflow-1",
            reference: args.data.reference,
            organizationId: args.data.organizationId,
            workspaceId: args.data.workspaceId,
            actorId: args.data.actorId,
            templateVersionId: args.data.templateVersionId,
            profile: args.data.profile,
            status: args.data.status,
            currentStageOrder: args.data.currentStageOrder,
            stages: args.data.stages.create.map((stage, index) => ({
              id: `workflow-stage-${index + 1}`,
              ...stage
            })),
            versions: [{
              id: "version-1",
              versionNumber: 1,
              filename: "actor-contract.pdf",
              mimeType: "application/pdf",
              sizeBytes: BigInt(document.size),
              sha256: documentSha256,
              isApprovalCopy: false
            }]
          };
        }
      }
    });
  };

  const result = await createDocumentGovernanceWorkflow({
    ...baseInput,
    prismaClient: mock.prismaClient,
    approverResolver: mock.approverResolver
  });

  assert.equal(result.id, "workflow-1");
  assert.equal(transactionAttempts, 2);
  assert.equal(storageCalls.uploads.length, beforeUploads + 1);
  assert.equal(storageCalls.verifications.length, beforeVerifications + 1);
  assert.equal(storageCalls.deletions.length, beforeDeletions);
  assert.equal(mock.calls.transactionOptions.isolationLevel, "Serializable");
  assert.equal(mock.calls.approverCalls.length, 2);
});
