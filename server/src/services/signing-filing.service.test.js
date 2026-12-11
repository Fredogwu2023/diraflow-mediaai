import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  writeFile,
  rm
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  startSigningFiling,
  completeSigningFiling
} from "./signing-filing.service.js";

const PDF = Buffer.from("%PDF-1.7\nFiling evidence\n%%EOF\n");

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function createHarness(options = {}) {
  const participants = [
    {
      id: "participant-1",
      email: "first@example.test",
      status: "CLOSED",
      signedAt: new Date("2026-12-08T10:00:00.000Z")
    },
    {
      id: "participant-2",
      email: "second@example.test",
      status: "CLOSED",
      signedAt: new Date("2026-12-08T11:00:00.000Z")
    }
  ];

  const deliveries = options.deliveries || [
    {
      id: "delivery-1",
      purpose: "FINAL_DISTRIBUTION",
      recipientParticipantId: "participant-1",
      status: "SENT"
    },
    {
      id: "delivery-2",
      purpose: "FINAL_DISTRIBUTION",
      recipientParticipantId: "participant-2",
      status: "DELIVERED"
    }
  ];

  const envelope = {
    id: "envelope-1",
    organizationId: "org-1",
    status: options.status || "SIGNED",
    finalStorageKey: "org/org-1/signing/final/envelope-1/final.pdf",
    finalSha256: sha256(PDF),
    finalisedAt: new Date("2026-12-08T12:00:00.000Z"),
    participants,
    deliveries,
    filingRecord: options.filingRecord || null,
    documentGovernanceWorkflow: {
      id: "governance-1",
      status: "LEGAL_SIGNING"
    }
  };

  const state = {
    envelope,
    participants,
    deliveries,
    events: [],
    governanceEvents: [],
    filingRecord: envelope.filingRecord,
    governanceUpdates: [],
    transactionCalls: 0
  };

  let nextId = 1;

  const prismaClient = {
    signingEnvelope: {
      findFirst: async ({ where }) =>
        where.id === envelope.id &&
        where.organizationId === envelope.organizationId
          ? envelope
          : null,

      update: async ({ where, data }) => {
        assert.equal(where.id, envelope.id);
        Object.assign(envelope, data);
        return envelope;
      }
    },

    filingRecord: {
      create: async ({ data }) => {
        const record = {
          id: `filing-${nextId++}`,
          ...data
        };
        state.filingRecord = record;
        envelope.filingRecord = record;
        return record;
      },

      update: async ({ where, data }) => {
        assert.equal(where.envelopeId, envelope.id);

        if (!state.filingRecord) {
          throw new Error("Filing record not found.");
        }

        Object.assign(state.filingRecord, data);
        envelope.filingRecord = state.filingRecord;
        return state.filingRecord;
      }
    },

    signingWorkflowEvent: {
      create: async ({ data }) => {
        state.events.push(data);
        return data;
      }
    },

    documentGovernanceWorkflow: {
      update: async ({ where, data }) => {
        assert.equal(where.id, "governance-1");
        state.governanceUpdates.push(data);
        Object.assign(envelope.documentGovernanceWorkflow, data);
        return envelope.documentGovernanceWorkflow;
      }
    },

    documentGovernanceEvent: {
      create: async ({ data }) => {
        state.governanceEvents.push(data);
        return data;
      }
    },

    $transaction: async (callback) => {
      state.transactionCalls += 1;
      return callback(prismaClient);
    }
  };

  const storageState = {
    uploads: [],
    verifications: [],
    deletions: []
  };

  const storageClient = {
    uploadStoredFile: async (input) => {
      storageState.uploads.push(input);
      return { key: input.key, sizeBytes: PDF.length };
    },

    verifyStoredObject: async (input) => {
      storageState.verifications.push(input);
      return { verified: true };
    },

    deleteStoredObject: async (input) => {
      storageState.deletions.push(input);
      return { deleted: true };
    }
  };

  return {
    state,
    prismaClient,
    storageClient,
    storageState
  };
}

test("blocks filing when any final-distribution delivery is not ready", async () => {
  const harness = createHarness({
    deliveries: [
      {
        id: "delivery-1",
        purpose: "FINAL_DISTRIBUTION",
        recipientParticipantId: "participant-1",
        status: "SENT"
      },
      {
        id: "delivery-1-retry",
        purpose: "FINAL_DISTRIBUTION",
        recipientParticipantId: "participant-1",
        status: "QUEUED"
      },
      {
        id: "delivery-2",
        purpose: "FINAL_DISTRIBUTION",
        recipientParticipantId: "participant-2",
        status: "DELIVERED"
      }
    ]
  });

  await assert.rejects(
    startSigningFiling({
      organizationId: "org-1",
      envelopeId: "envelope-1",
      startedById: "admin-1",
      prismaClient: harness.prismaClient
    }),
    (error) => error.code === "DISTRIBUTION_INCOMPLETE"
  );

  assert.equal(harness.state.envelope.status, "SIGNED");
  assert.equal(harness.state.filingRecord, null);
});

test("starts filing and records the distribution and filing transitions", async () => {
  const harness = createHarness();

  const result = await startSigningFiling({
    organizationId: "org-1",
    envelopeId: "envelope-1",
    startedById: "admin-1",
    prismaClient: harness.prismaClient
  });

  assert.equal(result.envelopeStatus, "EFILING_PENDING");
  assert.equal(result.alreadyStarted, false);
  assert.equal(result.filingRecord.status, "IN_PROGRESS");
  assert.equal(result.filingRecord.envelopeId, "envelope-1");

  assert.equal(harness.state.envelope.status, "EFILING_PENDING");
  assert.equal(
    harness.state.events.some(
      (event) => event.eventType === "FINAL_DISTRIBUTION_COMPLETED"
    ),
    true
  );
  assert.equal(
    harness.state.events.some(
      (event) => event.eventType === "EFILING_STARTED"
    ),
    true
  );
  assert.equal(harness.state.governanceEvents.length, 1);
});

test("starting an active filing again is idempotent", async () => {
  const record = {
    id: "filing-existing",
    envelopeId: "envelope-1",
    status: "IN_PROGRESS"
  };

  const harness = createHarness({
    status: "EFILING_PENDING",
    filingRecord: record
  });

  const result = await startSigningFiling({
    organizationId: "org-1",
    envelopeId: "envelope-1",
    startedById: "admin-1",
    prismaClient: harness.prismaClient
  });

  assert.equal(result.alreadyStarted, true);
  assert.equal(result.filingRecord.id, "filing-existing");
  assert.equal(harness.state.events.length, 0);
});

test("records verified filing evidence and closes the completed case", async () => {
  const harness = createHarness({
    status: "EFILING_PENDING",
    filingRecord: {
      id: "filing-existing",
      envelopeId: "envelope-1",
      status: "IN_PROGRESS"
    }
  });

  const directory = await mkdtemp(
    path.join(tmpdir(), "diraflow-filing-test-")
  );
  const evidencePath = path.join(directory, "evidence.pdf");

  try {
    await writeFile(evidencePath, PDF);

    const result = await completeSigningFiling({
      organizationId: "org-1",
      envelopeId: "envelope-1",
      filedById: "admin-1",
      filingReference: "CAC-TEST-2026-001",
      filingDestination: "Corporate Affairs Commission",
      notes: "Manual filing completed.",
      evidenceDocument: {
        path: evidencePath,
        mimetype: "application/pdf",
        size: PDF.length
      },
      prismaClient: harness.prismaClient,
      storageClient: harness.storageClient
    });

    assert.equal(result.envelopeStatus, "CLOSED");
    assert.equal(result.filingRecord.status, "FILED");
    assert.equal(result.filingRecord.filedById, "admin-1");
    assert.equal(
      result.filingRecord.filingReference,
      "CAC-TEST-2026-001"
    );
    assert.equal(
      result.filingRecord.filingDestination,
      "Corporate Affairs Commission"
    );
    assert.equal(result.filingRecord.evidenceSha256, sha256(PDF));
    assert.ok(result.filingRecord.evidenceStorageKey);
    assert.ok(result.filingRecord.submittedAt);
    assert.ok(result.filingRecord.filedAt);

    assert.equal(harness.state.envelope.status, "CLOSED");
    assert.equal(harness.state.storageState, undefined);
    assert.equal(harness.storageState.uploads.length, 1);
    assert.equal(harness.storageState.verifications.length, 1);
    assert.equal(harness.storageState.deletions.length, 0);

    assert.equal(
      harness.state.events.some(
        (event) => event.eventType === "EFILING_RECORDED"
      ),
      true
    );
    assert.equal(
      harness.state.events.some(
        (event) => event.eventType === "SIGNING_CASE_CLOSED"
      ),
      true
    );
    assert.equal(
      harness.state.governanceUpdates[0].status,
      "COMPLETED"
    );
    assert.equal(
      harness.state.governanceEvents[0].eventType,
      "EFILING_COMPLETED"
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("rejects incomplete distribution during filing completion and cleans up upload", async () => {
  const harness = createHarness({
    status: "EFILING_PENDING",
    filingRecord: {
      id: "filing-existing",
      envelopeId: "envelope-1",
      status: "IN_PROGRESS"
    },
    deliveries: [
      {
        id: "delivery-1",
        purpose: "FINAL_DISTRIBUTION",
        recipientParticipantId: "participant-1",
        status: "SENT"
      },
      {
        id: "delivery-1-retry",
        purpose: "FINAL_DISTRIBUTION",
        recipientParticipantId: "participant-1",
        status: "FAILED"
      },
      {
        id: "delivery-2",
        purpose: "FINAL_DISTRIBUTION",
        recipientParticipantId: "participant-2",
        status: "DELIVERED"
      }
    ]
  });

  const directory = await mkdtemp(
    path.join(tmpdir(), "diraflow-filing-test-")
  );
  const evidencePath = path.join(directory, "evidence.pdf");

  try {
    await writeFile(evidencePath, PDF);

    await assert.rejects(
      completeSigningFiling({
        organizationId: "org-1",
        envelopeId: "envelope-1",
        filedById: "admin-1",
        filingReference: "CAC-TEST-2026-002",
        filingDestination: "Corporate Affairs Commission",
        evidenceDocument: {
          path: evidencePath,
          mimetype: "application/pdf",
          size: PDF.length
        },
        prismaClient: harness.prismaClient,
        storageClient: harness.storageClient
      }),
      (error) => error.code === "DISTRIBUTION_INCOMPLETE"
    );

    assert.equal(harness.state.envelope.status, "EFILING_PENDING");
    assert.equal(harness.state.filingRecord.status, "IN_PROGRESS");
    assert.equal(harness.storageState.uploads.length, 1);
    assert.equal(harness.storageState.deletions.length, 1);
    assert.equal(harness.state.governanceUpdates.length, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
