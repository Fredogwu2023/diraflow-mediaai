import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  launchDocumentGovernanceLegalSigning,
  DocumentGovernanceSigningLaunchError,
} from "./document-governance-signing-launch.service.js";

const pdfBytes = Buffer.from("%PDF-1.7\nGovernance approved contract\n%%EOF");
const pdfSha256 = createHash("sha256").update(pdfBytes).digest("hex");

const signatories = [
  { name: "First Signatory", email: "first@example.test" },
  { name: "Second Signatory", email: "second@example.test" },
];

function makeHarness({
  workflowOverrides = {},
  existingEnvelope = null,
  organizationMembership = { id: "org-member-1" },
  workspaceMembership = { id: "workspace-member-1" },
  actorUser = (args) => ({ id: args.where.email.equals.startsWith("first") ? "actor-signer-1" : "actor-signer-2" }),
  actorEligibilityError = null,
  downloadError = null,
  downloadedBytes = pdfBytes,
  envelopeCreatorError = null,
} = {}) {
  const calls = {
    workflowQuery: [],
    organizationMembership: [],
    workspaceMembership: [],
    userQuery: [],
    actorEligibility: [],
    download: [],
    envelopeLookup: [],
    envelopeCreate: [],
    invitationLookup: [],
    invitationCreate: [],
    workflowUpdate: [],
    governanceEvent: [],
  };

  const workflow = {
    id: "workflow-1",
    organizationId: "org-1",
    workspaceId: "workspace-1",
    actorId: null,
    createdById: "creator-1",
    createdBy: { id: "creator-1", isActive: true },
    title: "Approved Contract",
    description: "Contract description",
    profile: "GENERAL",
    status: "APPROVED",
    legalSigningEnvelopeId: null,
    versions: [{
      id: "version-2",
      versionNumber: 2,
      filename: "approved-contract.pdf",
      mimeType: "application/pdf",
      sizeBytes: BigInt(pdfBytes.length),
      storageKey: "approved/source-1",
      sha256: pdfSha256,
      isApprovalCopy: true,
    }],
    ...workflowOverrides,
  };

  const envelopeParticipants = signatories.map((participant, index) => ({
    id: `participant-${index + 1}`,
    userId: null,
    name: participant.name,
    email: participant.email,
    signingOrder: index + 1,
    status: "PENDING",
  }));

  const createdEnvelope = {
    id: "envelope-1",
    organizationId: workflow.organizationId,
    workspaceId: workflow.workspaceId,
    actorId: workflow.actorId,
    senderId: workflow.createdById,
    externalReference: `DG-WORKFLOW-${workflow.id}`,
    title: workflow.title,
    status: "DRAFT",
    documentSha256: pdfSha256,
    documentSizeBytes: BigInt(pdfBytes.length),
    packageDocumentCount: 1,
    participants: envelopeParticipants,
  };

  const tx = {
    documentGovernanceWorkflow: {
      findUnique: async (args) => {
        calls.workflowQuery.push({ transaction: true, args });
        return {
          id: workflow.id,
          status: workflow.status,
          legalSigningEnvelopeId: workflow.legalSigningEnvelopeId,
        };
      },
      updateMany: async (args) => {
        calls.workflowUpdate.push(args);
        return { count: 1 };
      },
    },
    documentGovernanceEvent: {
      create: async (args) => {
        calls.governanceEvent.push(args);
        return args.data;
      },
    },
  };

  const prismaClient = {
    documentGovernanceWorkflow: {
      findUnique: async (args) => {
        calls.workflowQuery.push({ transaction: false, args });
        return workflow;
      },
    },
    organizationMember: {
      findFirst: async (args) => {
        calls.organizationMembership.push(args);
        return organizationMembership;
      },
    },
    workspaceMember: {
      findFirst: async (args) => {
        calls.workspaceMembership.push(args);
        return workspaceMembership;
      },
    },
    user: {
      findFirst: async (args) => {
        calls.userQuery.push(args);
        return typeof actorUser === "function" ? actorUser(args) : actorUser;
      },
    },
    signingEnvelope: {
      findFirst: async (args) => {
        calls.envelopeLookup.push(args);
        return existingEnvelope;
      },
      findUnique: async (args) => {
        calls.envelopeStatusLookup = args;
        const currentEnvelope = existingEnvelope ?? createdEnvelope;
        return currentEnvelope
          ? { status: currentEnvelope.status }
          : null;
      },
    },
    signingInvitation: {
      findFirst: async (args) => {
        calls.invitationLookup.push(args);
        return null;
      },
    },
    $transaction: async (callback, options) => {
      calls.transactionOptions = options;
      return callback(tx);
    },
  };

  const storageClient = {
    downloadStoredObjectToFile: async ({ key, filePath }) => {
      calls.download.push({ key, filePath });
      if (downloadError) throw downloadError;
      await writeFile(filePath, downloadedBytes);
    },
  };

  const signingEnvelopeCreator = async (args) => {
    calls.envelopeCreate.push(args);
    if (envelopeCreatorError) throw envelopeCreatorError;

    if (args.actorId) {
      const participants = await Promise.all(
        args.participants.map(async (participant, index) => {
          const user = await prismaClient.user.findFirst({
            where: {
              email: { equals: participant.email, mode: "insensitive" },
              isActive: true,
            },
          });

          return {
            ...participant,
            userId: user?.id ?? null,
            signingOrder: index + 1,
          };
        }),
      );

      return { ...createdEnvelope, participants };
    }

    return createdEnvelope;
  };

  const invitationCreator = async (args) => {
    calls.invitationCreate.push(args);
    createdEnvelope.status = "AWAITING_SIGNATURES";
    return {
      envelopeId: "envelope-1",
      participantId: "participant-1",
      deliveryStatus: "SENT",
    };
  };

  const actorEligibilityChecker = async (args) => {
    calls.actorEligibility.push(args);
    if (actorEligibilityError) throw actorEligibilityError;
  };

  return {
    calls,
    workflow,
    createdEnvelope,
    prismaClient,
    storageClient,
    signingEnvelopeCreator,
    invitationCreator,
    actorEligibilityChecker,
  };
}

async function makeTempDirectory(t) {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "dg-signing-launch-test-"),
  );
  t.after(async () => rm(directory, { recursive: true, force: true }));
  return directory;
}

function makeInput(harness, tempDirectory, overrides = {}) {
  return {
    workflowId: "workflow-1",
    participants: signatories,
    prismaClient: harness.prismaClient,
    storageClient: harness.storageClient,
    signingEnvelopeCreator: harness.signingEnvelopeCreator,
    invitationCreator: harness.invitationCreator,
    actorEligibilityChecker: harness.actorEligibilityChecker,
    tempDirectory,
    ...overrides,
  };
}

test("rejects a workflow that has not completed internal approval", async (t) => {
  const harness = makeHarness({
    workflowOverrides: { status: "IN_REVIEW" },
  });
  const tempDirectory = await makeTempDirectory(t);

  await assert.rejects(
    launchDocumentGovernanceLegalSigning(
      makeInput(harness, tempDirectory),
    ),
    (error) =>
      error instanceof DocumentGovernanceSigningLaunchError &&
      error.code === "WORKFLOW_NOT_APPROVED" &&
      error.statusCode === 409,
  );

  assert.equal(harness.calls.envelopeCreate.length, 0);
  assert.equal(harness.calls.download.length, 0);
});

test("requires the workflow creator to remain an organisation member", async (t) => {
  const harness = makeHarness({ organizationMembership: null });
  const tempDirectory = await makeTempDirectory(t);

  await assert.rejects(
    launchDocumentGovernanceLegalSigning(
      makeInput(harness, tempDirectory),
    ),
    (error) => error.code === "WORKFLOW_CREATOR_NOT_ORGANIZATION_MEMBER",
  );

  assert.equal(harness.calls.envelopeCreate.length, 0);
});

test("requires workspace membership when the workflow has a workspace", async (t) => {
  const harness = makeHarness({ workspaceMembership: null });
  const tempDirectory = await makeTempDirectory(t);

  await assert.rejects(
    launchDocumentGovernanceLegalSigning(
      makeInput(harness, tempDirectory),
    ),
    (error) => error.code === "WORKFLOW_CREATOR_NOT_WORKSPACE_MEMBER",
  );

  assert.equal(harness.calls.envelopeCreate.length, 0);
});

test("rejects an approved PDF whose downloaded bytes fail integrity verification", async (t) => {
  const harness = makeHarness({
    downloadedBytes: Buffer.from("%PDF-1.7\nTampered document"),
  });
  const tempDirectory = await makeTempDirectory(t);

  await assert.rejects(
    launchDocumentGovernanceLegalSigning(
      makeInput(harness, tempDirectory),
    ),
    (error) => error.code === "APPROVED_DOCUMENT_INTEGRITY_FAILURE",
  );

  assert.equal(harness.calls.envelopeCreate.length, 0);
  assert.equal(harness.calls.invitationCreate.length, 0);
});

test("creates a general signing envelope with explicit signatory order and invites only the first signatory", async (t) => {
  const harness = makeHarness();
  const tempDirectory = await makeTempDirectory(t);

  const result = await launchDocumentGovernanceLegalSigning(
    makeInput(harness, tempDirectory),
  );

  assert.equal(result.workflowId, "workflow-1");
  assert.equal(result.envelopeId, "envelope-1");
  assert.equal(result.status, "AWAITING_SIGNATURES");
  assert.equal(result.actorContract, false);
  assert.equal(result.reusedExistingEnvelope, false);

  const createArgs = harness.calls.envelopeCreate[0];
  assert.equal(createArgs.externalReference, "DG-WORKFLOW-workflow-1");
  assert.deepEqual(createArgs.participants, signatories);
  assert.equal(createArgs.senderId, "creator-1");
  assert.equal(createArgs.file.mimetype, "application/pdf");

  assert.equal(harness.calls.invitationCreate.length, 1);
  assert.equal(
    harness.calls.invitationCreate[0].envelopeId,
    "envelope-1",
  );
  assert.equal(
    harness.calls.invitationCreate[0].invitedById,
    "creator-1",
  );

  assert.equal(harness.calls.governanceEvent.length, 1);
  assert.equal(
    harness.calls.governanceEvent[0].data.eventType,
    "LEGAL_SIGNING_LAUNCHED",
  );
  assert.equal(
    harness.calls.governanceEvent[0].data.metadata.documentVersionId,
    "version-2",
  );
  assert.equal(
    harness.calls.governanceEvent[0].data.metadata.documentSha256,
    pdfSha256,
  );
  assert.equal(
    harness.calls.workflowUpdate[0].data.status,
    "LEGAL_SIGNING",
  );
  assert.equal(
    harness.calls.transactionOptions.isolationLevel,
    "Serializable",
  );
});

test("reuses a matching existing envelope without creating a duplicate", async (t) => {
  const seed = makeHarness();
  const existingEnvelope = {
    ...seed.createdEnvelope,
    createdAt: new Date(),
    participants: seed.createdEnvelope.participants,
  };

  const harness = makeHarness({ existingEnvelope });
  const tempDirectory = await makeTempDirectory(t);

  const result = await launchDocumentGovernanceLegalSigning(
    makeInput(harness, tempDirectory),
  );

  assert.equal(result.reusedExistingEnvelope, true);
  assert.equal(harness.calls.envelopeCreate.length, 0);
  assert.equal(harness.calls.download.length, 0);
  assert.equal(harness.calls.invitationCreate.length, 1);
});

test("rejects an existing envelope whose document checksum differs", async (t) => {
  const seed = makeHarness();
  const existingEnvelope = {
    ...seed.createdEnvelope,
    documentSha256: "0".repeat(64),
  };
  const harness = makeHarness({ existingEnvelope });
  const tempDirectory = await makeTempDirectory(t);

  await assert.rejects(
    launchDocumentGovernanceLegalSigning(
      makeInput(harness, tempDirectory),
    ),
    (error) => error.code === "SIGNING_ENVELOPE_MISMATCH",
  );

  assert.equal(harness.calls.envelopeCreate.length, 0);
  assert.equal(harness.calls.invitationCreate.length, 0);
});

test("does not create a duplicate invitation when the first signatory already has an active invitation", async (t) => {
  const harness = makeHarness();
  harness.prismaClient.signingInvitation.findFirst = async (args) => {
    harness.calls.invitationLookup.push(args);
    return { id: "active-invitation-1" };
  };

  const tempDirectory = await makeTempDirectory(t);

  const result = await launchDocumentGovernanceLegalSigning(
    makeInput(harness, tempDirectory),
  );

  assert.equal(result.invitation.invitationCreated, false);
  assert.equal(result.invitation.invitationAlreadyActive, true);
  assert.equal(harness.calls.invitationCreate.length, 0);
});

test("Actor contracts require eligible registered signatories and do not create public invitations", async (t) => {
  const harness = makeHarness({
    workflowOverrides: {
      profile: "ACTOR_CONTRACT",
      actorId: "actor-1",
    },
    actorUser: { id: "actor-signer-1" },
  });

  const tempDirectory = await makeTempDirectory(t);

  const result = await launchDocumentGovernanceLegalSigning(
    makeInput(harness, tempDirectory),
  );

  assert.equal(result.actorContract, true);
  assert.equal(harness.calls.actorEligibility.length, 4);
  assert.equal(harness.calls.envelopeCreate.length, 1);
  assert.equal(harness.calls.invitationCreate.length, 0);

  assert.deepEqual(
    harness.calls.envelopeCreate[0].participants,
    signatories,
  );
});

test("Actor contract launch fails closed when signer eligibility is denied", async (t) => {
  const harness = makeHarness({
    workflowOverrides: {
      profile: "ACTOR_CONTRACT",
      actorId: "actor-1",
    },
    actorEligibilityError: Object.assign(
      new Error("Actor signer is not authorised."),
      { statusCode: 403 },
    ),
  });

  const tempDirectory = await makeTempDirectory(t);

  await assert.rejects(
    launchDocumentGovernanceLegalSigning(
      makeInput(harness, tempDirectory),
    ),
    /Actor signer is not authorised/,
  );

  assert.equal(harness.calls.envelopeCreate.length, 0);
  assert.equal(harness.calls.invitationCreate.length, 0);
});

test("requires registered accounts for Actor contract signatories", async (t) => {
  const harness = makeHarness({
    workflowOverrides: {
      profile: "ACTOR_CONTRACT",
      actorId: "actor-1",
    },
    actorUser: null,
  });

  const tempDirectory = await makeTempDirectory(t);

  await assert.rejects(
    launchDocumentGovernanceLegalSigning(
      makeInput(harness, tempDirectory),
    ),
    (error) => error.code === "ACTOR_SIGNATORY_MUST_BE_REGISTERED",
  );

  assert.equal(harness.calls.envelopeCreate.length, 0);
});

test("rejects Actor contract workflows without an Actor or workspace", async (t) => {
  const harness = makeHarness({
    workflowOverrides: {
      profile: "ACTOR_CONTRACT",
      actorId: null,
    },
  });

  const tempDirectory = await makeTempDirectory(t);

  await assert.rejects(
    launchDocumentGovernanceLegalSigning(
      makeInput(harness, tempDirectory),
    ),
    (error) => error.code === "INVALID_ACTOR_WORKFLOW",
  );

  assert.equal(harness.calls.envelopeCreate.length, 0);
});

test("rejects a workflow already linked to a missing envelope", async (t) => {
  const harness = makeHarness({
    workflowOverrides: {
      legalSigningEnvelopeId: "missing-envelope",
    },
  });

  const tempDirectory = await makeTempDirectory(t);

  await assert.rejects(
    launchDocumentGovernanceLegalSigning(
      makeInput(harness, tempDirectory),
    ),
    (error) => error.code === "LINKED_ENVELOPE_MISSING",
  );

  assert.equal(harness.calls.envelopeCreate.length, 0);
});

test("does not create a second launch event when the workflow is already linked to the same envelope", async (t) => {
  const seed = makeHarness();
  const existingEnvelope = {
    ...seed.createdEnvelope,
    createdAt: new Date(),
  };

  const harness = makeHarness({
    existingEnvelope,
    workflowOverrides: {
      status: "LEGAL_SIGNING",
      legalSigningEnvelopeId: "envelope-1",
    },
  });

  const tempDirectory = await makeTempDirectory(t);

  const result = await launchDocumentGovernanceLegalSigning(
    makeInput(harness, tempDirectory),
  );

  assert.equal(result.reusedExistingEnvelope, true);
  assert.equal(harness.calls.workflowUpdate.length, 0);
  assert.equal(harness.calls.governanceEvent.length, 0);
});



test("preserves the primary launch error when temporary cleanup also fails", async (t) => {
  const primaryError = new Error("Document download failed.");
  const cleanupError = new Error("Temporary cleanup failed.");
  const harness = makeHarness({ downloadError: primaryError });
  const tempDirectory = await makeTempDirectory(t);
  const reportedCleanupErrors = [];

  await assert.rejects(
    launchDocumentGovernanceLegalSigning(
      makeInput(harness, tempDirectory, {
        removeTemporaryDirectory: async () => {
          throw cleanupError;
        },
        cleanupErrorReporter: (error) => {
          reportedCleanupErrors.push(error);
        },
      }),
    ),
    (error) => error === primaryError,
  );

  assert.deepEqual(reportedCleanupErrors, [cleanupError]);
  assert.equal(harness.calls.envelopeCreate.length, 0);
});

test("reports temporary cleanup failure after otherwise successful envelope creation", async (t) => {
  const cleanupError = new Error("Temporary cleanup failed.");
  const harness = makeHarness();
  const tempDirectory = await makeTempDirectory(t);

  await assert.rejects(
    launchDocumentGovernanceLegalSigning(
      makeInput(harness, tempDirectory, {
        removeTemporaryDirectory: async () => {
          throw cleanupError;
        },
        cleanupErrorReporter: () => {
          throw new Error("Reporter should not be called for a successful launch.");
        },
      }),
    ),
    (error) =>
      error instanceof DocumentGovernanceSigningLaunchError &&
      error.code === "TEMPORARY_DIRECTORY_CLEANUP_FAILED" &&
      error.statusCode === 500,
  );

  assert.equal(harness.calls.envelopeCreate.length, 1);
  assert.equal(harness.calls.invitationCreate.length, 0);
});
