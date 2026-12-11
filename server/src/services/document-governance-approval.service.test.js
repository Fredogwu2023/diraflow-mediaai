import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PDFDocument } from "pdf-lib";

import {
  decideDocumentGovernanceStage,
  DocumentGovernanceApprovalError
} from "./document-governance-approval.service.js";

const tempDirectory = await mkdtemp(
  path.join(os.tmpdir(), "dg-approval-test-")
);

const pdf = await PDFDocument.create();
pdf.addPage([600, 800]);
const sourcePdf = Buffer.from(await pdf.save());
const sourcePath = path.join(tempDirectory, "source.pdf");
await writeFile(sourcePath, sourcePdf);

const sourceSha256 = createHash("sha256")
  .update(sourcePdf)
  .digest("hex");

const signaturePng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXioAAAAASUVORK5CYII=",
  "base64"
);

const baseInput = {
  workflowId: "workflow-1",
  stageId: "stage-1",
  userId: "approver-1",
  decision: "APPROVE_AND_SIGN",
  signerName: "Approver One",
  signerEmail: "approver@example.test",
  signatureKind: "DRAWN",
  signatureBuffer: signaturePng,
  signatureMimeType: "image/png",
  signaturePlacement: {
    pageIndex: 0,
    x: 0.1,
    y: 0.1,
    width: 0.25,
    height: 0.08
  }
};

function makeHarness({ stageCount = 2, assignedUserId = "approver-1" } = {}) {
  const state = {
    workflow: {
      id: "workflow-1",
      organizationId: "org-1",
      status: "IN_REVIEW",
      currentStageOrder: 1,
      createdBy: {
        id: "creator-1",
        email: "creator@example.test",
        isActive: true
      }
    },
    versions: [{
      id: "version-1",
      workflowId: "workflow-1",
      versionNumber: 1,
      filename: "contract.pdf",
      mimeType: "application/pdf",
      sizeBytes: BigInt(sourcePdf.length),
      storageKey: "org/org-1/document-governance/sources/source-1",
      sha256: sourceSha256,
      isApprovalCopy: false
    }],
    stages: Array.from({ length: stageCount }, (_, index) => ({
      id: `stage-${index + 1}`,
      workflowId: "workflow-1",
      stageOrder: index + 1,
      name: `Stage ${index + 1}`,
      assignedUserId: index === 0 ? assignedUserId : `approver-${index + 1}`,
      status: index === 0 ? "ACTIVE" : "PENDING",
      activatedAt: null,
      completedAt: null
    })),
    actions: [],
    events: [],
    returns: [],
    returnEvents: [],
    deleted: [],
    uploaded: [],
    verified: [],
    downloads: [],
    objects: new Map([
      ["org/org-1/document-governance/sources/source-1", sourcePdf]
    ]),
    transactionOptions: null,
    stageLookups: []
  };

  function stageWithWorkflow(stage) {
    return {
      ...stage,
      workflow: {
        ...state.workflow,
        versions: [...state.versions].sort(
          (a, b) => b.versionNumber - a.versionNumber
        ).slice(0, 1)
      }
    };
  }

  const tx = {
    documentGovernanceStage: {
      findFirst: async ({ where }) => {
        if (where.id) {
          state.stageLookups.push(where);
          const stage = state.stages.find(
            (item) =>
              item.id === where.id &&
              item.workflowId === where.workflowId
          );
          if (stage) {
            const result = stageWithWorkflow(stage);
            return result;
          }
          return null;
        }

        if (where.stageOrder?.gt !== undefined) {
          return state.stages
            .filter((item) =>
              item.workflowId === where.workflowId &&
              item.stageOrder > where.stageOrder.gt &&
              item.status === "PENDING"
            )
            .sort((a, b) => a.stageOrder - b.stageOrder)[0] ?? null;
        }

        return null;
      },
      update: async ({ where, data }) => {
        const stage = state.stages.find((item) => item.id === where.id);
        Object.assign(stage, data);
        return stage;
      },
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const stage of state.stages) {
          if (
            stage.workflowId === where.workflowId &&
            stage.status === where.status
          ) {
            Object.assign(stage, data);
            count += 1;
          }
        }
        return { count };
      }
    },
    documentGovernanceVersion: {
      create: async ({ data }) => {
        const version = { id: `version-${state.versions.length + 1}`, ...data };
        state.versions.push(version);
        return version;
      }
    },
    documentGovernanceAction: {
      create: async ({ data }) => {
        const action = { id: `action-${state.actions.length + 1}`, ...data };
        state.actions.push(action);
        return action;
      }
    },
    documentGovernanceWorkflow: {
      update: async ({ where, data }) => {
        assert.equal(where.id, "workflow-1");
        Object.assign(state.workflow, data);
        return state.workflow;
      }
    },
    documentGovernanceEvent: {
      create: async ({ data }) => {
        const event = { id: `event-${state.events.length + 1}`, ...data };
        state.events.push(event);
        return event;
      }
    },
    documentGovernanceReturn: {
      create: async ({ data }) => {
        const documentReturn = {
          id: `return-${state.returns.length + 1}`,
          ...data
        };
        state.returns.push(documentReturn);
        return documentReturn;
      },
      update: async ({ where, data }) => {
        const documentReturn = state.returns.find(
          (item) => item.id === where.id
        );
        assert.ok(documentReturn, "Expected rejection return record");
        Object.assign(documentReturn, data);
        return documentReturn;
      }
    },
    documentGovernanceReturnEvent: {
      create: async ({ data }) => {
        const event = {
          id: `return-event-${state.returnEvents.length + 1}`,
          ...data
        };
        state.returnEvents.push(event);
        return event;
      }
    }
  };
  const prismaClient = {
    ...tx,
    $transaction: async (callback, options) => {
      state.transactionOptions = options;
      return callback(tx);
    }
  };

  const storageClient = {
    downloadStoredObjectToFile: async ({ key, filePath }) => {
      state.downloads.push(key);
      const buffer = state.objects.get(key);
      if (!buffer) {
        throw new Error(`Stored test object not found: ${key}`);
      }
      await writeFile(filePath, buffer);
      return { filePath, sizeBytes: buffer.length };
    },
    uploadStoredBuffer: async (args) => {
      state.uploaded.push(args);
      state.objects.set(args.key, args.buffer);
      return {
        key: args.key,
        sizeBytes: args.buffer.length,
        contentType: args.contentType
      };
    },
    verifyStoredObject: async (args) => {
      state.verified.push(args);
      return {
        sizeBytes: args.expectedSize,
        contentType: args.expectedContentType
      };
    },
    deleteStoredObject: async ({ key }) => {
      state.deleted.push(key);
      state.objects.delete(key);
    }
  };

  return { state, prismaClient, storageClient };
}

test("approval creates a new immutable PDF version and advances the next stage", async () => {
  const mock = makeHarness();

  const result = await decideDocumentGovernanceStage({
    ...baseInput,
    prismaClient: mock.prismaClient,
    storageClient: mock.storageClient
  });

  assert.equal(result.decision, "APPROVE_AND_SIGN");
  assert.equal(mock.state.actions.length, 1);
  assert.equal(mock.state.versions.length, 2);
  assert.equal(mock.state.versions[1].versionNumber, 2);
  assert.equal(mock.state.versions[1].isApprovalCopy, true);
  assert.equal(mock.state.stages[0].status, "APPROVED");
  assert.equal(mock.state.stages[1].status, "ACTIVE");
  assert.equal(mock.state.workflow.status, "IN_REVIEW");
  assert.equal(mock.state.workflow.currentStageOrder, 2);
  assert.equal(mock.state.uploaded.length, 2);
  assert.equal(mock.state.verified.length, 2);
  assert.deepEqual(mock.state.deleted, []);
  assert.equal(mock.state.events[0].eventType, "APPROVAL_STAGE_COMPLETED");
  assert.equal(mock.state.transactionOptions.isolationLevel, "Serializable");

  const approvalPdf = mock.state.uploaded.find(
    (item) => item.contentType === "application/pdf"
  );
  const embeddedPdf = await PDFDocument.load(approvalPdf.buffer);
  assert.equal(embeddedPdf.getPageCount(), 1);
});

test("final internal approval marks the workflow APPROVED without creating legal signing", async () => {
  const mock = makeHarness({ stageCount: 1 });

  await decideDocumentGovernanceStage({
    ...baseInput,
    prismaClient: mock.prismaClient,
    storageClient: mock.storageClient
  });

  assert.equal(mock.state.workflow.status, "APPROVED");
  assert.ok(mock.state.workflow.approvedAt instanceof Date);
  assert.equal(mock.state.events[0].eventType, "INTERNAL_APPROVAL_COMPLETED");
  assert.equal(mock.state.workflow.legalSigningEnvelopeId, undefined);
});

test("sequential approvals use the previous signed PDF as the next source", async () => {
  const mock = makeHarness({ stageCount: 2 });

  await decideDocumentGovernanceStage({
    ...baseInput,
    prismaClient: mock.prismaClient,
    storageClient: mock.storageClient
  });

  const firstApprovalVersion = mock.state.versions[1];

  assert.ok(firstApprovalVersion);
  assert.equal(mock.state.actions[0].approvalCopyVersionId, firstApprovalVersion.id);

  await decideDocumentGovernanceStage({
    ...baseInput,
    stageId: "stage-2",
    userId: "approver-2",
    signerName: "Approver Two",
    signerEmail: "approver2@example.test",
    prismaClient: mock.prismaClient,
    storageClient: mock.storageClient
  });

  assert.equal(mock.state.downloads.length, 2);
  assert.equal(
    mock.state.downloads[0],
    "org/org-1/document-governance/sources/source-1"
  );
  assert.equal(
    mock.state.downloads[1],
    firstApprovalVersion.storageKey
  );

  assert.equal(mock.state.actions.length, 2);
  assert.equal(
    mock.state.actions[1].sourceVersionId,
    firstApprovalVersion.id
  );
  assert.equal(mock.state.versions.length, 3);
  assert.equal(mock.state.versions[2].versionNumber, 3);
  assert.equal(mock.state.versions[2].isApprovalCopy, true);
  assert.equal(mock.state.stages[0].status, "APPROVED");
  assert.equal(mock.state.stages[1].status, "APPROVED");
  assert.equal(mock.state.workflow.status, "APPROVED");
  assert.equal(mock.state.events.length, 2);
  assert.equal(
    mock.state.events[1].eventType,
    "INTERNAL_APPROVAL_COMPLETED"
  );

  const finalPdfUpload = mock.state.uploaded
    .filter((item) => item.contentType === "application/pdf")
    .at(-1);

  const finalPdf = await PDFDocument.load(finalPdfUpload.buffer);
  assert.equal(finalPdf.getPageCount(), 1);
});
test("rejection requires a reason and terminates pending stages", async () => {
  const mock = makeHarness();

  await assert.rejects(
    decideDocumentGovernanceStage({
      ...baseInput,
      decision: "REJECT",
      reason: "   ",
      prismaClient: mock.prismaClient,
      storageClient: mock.storageClient
    }),
    (error) =>
      error instanceof DocumentGovernanceApprovalError &&
      error.code === "REJECTION_REASON_REQUIRED"
  );

  let emailAttempts = 0;
  const result = await decideDocumentGovernanceStage({
    ...baseInput,
    decision: "REJECT",
    reason: "Missing required production rights evidence.",
    prismaClient: mock.prismaClient,
    storageClient: mock.storageClient,
    emailSender: async () => { emailAttempts += 1; },
    publicBaseUrl: null
  });

  assert.equal(result.decision, "REJECT");
  assert.equal(mock.state.workflow.status, "REJECTED");
  assert.equal(
    mock.state.workflow.rejectionReason,
    "Missing required production rights evidence."
  );
  assert.equal(mock.state.stages[0].status, "REJECTED");
  assert.equal(mock.state.stages[1].status, "CANCELLED");
  assert.equal(mock.state.versions.length, 1);
  assert.equal(mock.state.uploaded.length, 0);
  assert.equal(mock.state.events[0].eventType, "APPROVAL_REJECTED");
  assert.equal(mock.state.returns.length, 1);
  assert.equal(mock.state.returns[0].status, "FAILED");
  assert.equal(mock.state.returns[0].workflowId, "workflow-1");
  assert.equal(
    mock.state.returnEvents[0].eventType,
    "RETURN_CREATED"
  );
  assert.equal(emailAttempts, 0);
});

test("rejection retries a serializable transaction conflict without duplicating the action", async () => {
  const mock = makeHarness();
  const originalTransaction = mock.prismaClient.$transaction.bind(mock.prismaClient);
  let transactionAttempts = 0;
  let emailAttempts = 0;

  mock.prismaClient.$transaction = async (callback, options) => {
    transactionAttempts += 1;

    if (transactionAttempts === 1) {
      const error = new Error("Simulated serialization conflict");
      error.code = "P2034";
      throw error;
    }

    return originalTransaction(callback, options);
  };

  const result = await decideDocumentGovernanceStage({
    ...baseInput,
    decision: "REJECT",
    reason: "The submitted document requires correction.",
    prismaClient: mock.prismaClient,
    storageClient: mock.storageClient,
    emailSender: async () => { emailAttempts += 1; },
    publicBaseUrl: "https://app.example.test"
  });

  // Two rejection attempts plus one post-commit delivery-status transaction.
  assert.equal(transactionAttempts, 3);
  assert.equal(emailAttempts, 1);
  assert.equal(mock.state.returns.length, 1);
  assert.equal(mock.state.returns[0].status, "SENT");
  assert.equal(result.decision, "REJECT");
  assert.equal(mock.state.actions.length, 1);
  assert.equal(
    mock.state.events.filter(
      (event) => event.eventType === "APPROVAL_REJECTED"
    ).length,
    1
  );
  assert.equal(mock.state.workflow.status, "REJECTED");
  assert.equal(mock.state.stages[1].status, "CANCELLED");
});
test("rejection emails the originator after the return record is committed", async () => {
  const mock = makeHarness();
  let emailArguments = null;
  let rejectionWasCommittedBeforeEmail = false;

  const result = await decideDocumentGovernanceStage({
    ...baseInput,
    decision: "REJECT",
    reason: "Production rights evidence is incomplete.",
    prismaClient: mock.prismaClient,
    storageClient: mock.storageClient,
    publicBaseUrl: "https://app.example.test/base/",
    emailSender: async (args) => {
      emailArguments = args;
      rejectionWasCommittedBeforeEmail =
        mock.state.workflow.status === "REJECTED" &&
        mock.state.returns.length === 1;
    }
  });

  assert.equal(result.decision, "REJECT");
  assert.equal(rejectionWasCommittedBeforeEmail, true);
  assert.equal(emailArguments.organizationId, "org-1");
  assert.equal(emailArguments.to, "creator@example.test");
  assert.match(
    emailArguments.text,
    /https:\/\/app\.example\.test\/base\/document-governance\/return\?token=/
  );
  assert.equal(mock.state.returns.length, 1);
  assert.equal(mock.state.returns[0].status, "SENT");
  assert.ok(mock.state.returns[0].sentAt instanceof Date);
  assert.equal(
    mock.state.returnEvents.some(
      (event) => event.eventType === "RETURN_EMAIL_SENT"
    ),
    true
  );

  const token = new URL(
    emailArguments.text.match(/https:\/\/\S+/)[0]
  ).searchParams.get("token");

  assert.ok(token);
  assert.notEqual(
    mock.state.returns[0].linkTokenHash,
    token
  );
  assert.equal(
    mock.state.returns[0].linkTokenHash,
    createHash("sha256").update(token).digest("hex")
  );
});

test("email failure leaves the rejection committed and records failed delivery", async () => {
  const mock = makeHarness();

  const result = await decideDocumentGovernanceStage({
    ...baseInput,
    decision: "REJECT",
    reason: "The document needs correction.",
    prismaClient: mock.prismaClient,
    storageClient: mock.storageClient,
    publicBaseUrl: "https://app.example.test",
    emailSender: async () => {
      const error = new Error("SMTP credentials must not be persisted");
      error.code = "SMTP_UNAVAILABLE";
      throw error;
    }
  });

  assert.equal(result.decision, "REJECT");
  assert.equal(mock.state.workflow.status, "REJECTED");
  assert.equal(mock.state.returns.length, 1);
  assert.equal(mock.state.returns[0].status, "FAILED");

  const failedEvent = mock.state.returnEvents.find(
    (event) => event.eventType === "RETURN_EMAIL_FAILED"
  );

  assert.ok(failedEvent);
  assert.deepEqual(failedEvent.metadata, {
    failureCode: "SMTP_UNAVAILABLE"
  });
  assert.equal(
    JSON.stringify(failedEvent.metadata).includes("credentials"),
    false
  );
});

test("missing public URL records failed delivery without sending email", async () => {
  const mock = makeHarness();
  let emailAttempts = 0;

  const result = await decideDocumentGovernanceStage({
    ...baseInput,
    decision: "REJECT",
    reason: "The document needs correction.",
    prismaClient: mock.prismaClient,
    storageClient: mock.storageClient,
    publicBaseUrl: null,
    emailSender: async () => { emailAttempts += 1; }
  });

  assert.equal(result.decision, "REJECT");
  assert.equal(mock.state.workflow.status, "REJECTED");
  assert.equal(emailAttempts, 0);
  assert.equal(mock.state.returns.length, 1);
  assert.equal(mock.state.returns[0].status, "FAILED");

  const failedEvent = mock.state.returnEvents.find(
    (event) => event.eventType === "RETURN_EMAIL_FAILED"
  );

  assert.equal(
    failedEvent.metadata.failureCode,
    "DOCUMENT_GOVERNANCE_PUBLIC_URL_NOT_CONFIGURED"
  );
});
test("approval enforces organisation and workspace scope on both stage lookups", async () => {
  const mock = makeHarness();

  await decideDocumentGovernanceStage({
    ...baseInput,
    organizationId: "org-1",
    workspaceId: "workspace-1",
    prismaClient: mock.prismaClient,
    storageClient: mock.storageClient
  });

  const expectedScope = {
    is: {
      organizationId: "org-1",
      workspaceId: "workspace-1"
    }
  };

  assert.equal(mock.state.stageLookups.length, 2);
  for (const where of mock.state.stageLookups) {
    assert.deepEqual(where.workflow, expectedScope);
  }
});

test("an unassigned user cannot approve", async () => {
  const mock = makeHarness({ assignedUserId: "another-user" });

  await assert.rejects(
    decideDocumentGovernanceStage({
      ...baseInput,
      prismaClient: mock.prismaClient,
      storageClient: mock.storageClient
    }),
    (error) =>
      error instanceof DocumentGovernanceApprovalError &&
      error.code === "NOT_ASSIGNED_APPROVER"
  );

  assert.equal(mock.state.uploaded.length, 0);
  assert.equal(mock.state.actions.length, 0);
});

test("signature storage verification failure triggers cleanup", async () => {
  const mock = makeHarness();
  const originalVerify = mock.storageClient.verifyStoredObject;

  mock.storageClient.verifyStoredObject = async (args) => {
    mock.state.verified.push(args);
    throw new Error("simulated verification failure");
  };

  await assert.rejects(
    decideDocumentGovernanceStage({
      ...baseInput,
      prismaClient: mock.prismaClient,
      storageClient: mock.storageClient
    }),
    /simulated verification failure/
  );

  assert.equal(mock.state.uploaded.length, 1);
  assert.equal(mock.state.deleted.length, 1);
  assert.equal(mock.state.deleted[0], mock.state.uploaded[0].key);
  assert.equal(mock.state.actions.length, 0);
  assert.equal(mock.state.versions.length, 1);

  mock.storageClient.verifyStoredObject = originalVerify;
});

test("uncertain transaction outcome preserves uploaded approval evidence", async () => {
  const mock = makeHarness();
  const originalTransaction = mock.prismaClient.$transaction;

  mock.prismaClient.$transaction = async (callback, options) => {
    await originalTransaction(callback, options);
    const error = new Error("Simulated connection loss after commit");
    error.code = "P1001";
    throw error;
  };

  await assert.rejects(
    decideDocumentGovernanceStage({
      ...baseInput,
      prismaClient: mock.prismaClient,
      storageClient: mock.storageClient
    }),
    /Simulated connection loss after commit/
  );

  assert.equal(mock.state.actions.length, 1);
  assert.equal(mock.state.versions.length, 2);
  assert.equal(mock.state.deleted.length, 0);
  assert.equal(mock.state.objects.size, 3);
});
test("invalid signature placement is rejected before storage upload", async () => {
  const mock = makeHarness();

  await assert.rejects(
    decideDocumentGovernanceStage({
      ...baseInput,
      signaturePlacement: {
        pageIndex: 0,
        x: 0.9,
        y: 0.1,
        width: 0.2,
        height: 0.1
      },
      prismaClient: mock.prismaClient,
      storageClient: mock.storageClient
    }),
    (error) =>
      error instanceof DocumentGovernanceApprovalError &&
      error.code === "INVALID_SIGNATURE_PLACEMENT"
  );

  assert.equal(mock.state.uploaded.length, 0);
});









