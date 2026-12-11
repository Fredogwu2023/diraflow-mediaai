import assert from "node:assert/strict";
import test from "node:test";
import { listSigningEnvelopes } from "./signing-envelope-list.service.js";

test("list is scoped to organisation and selected workspace", async () => {
  let query;

  const result = await listSigningEnvelopes({
    organizationId: "org-1",
    workspaceId: "workspace-1",
    prismaClient: {
      signingEnvelope: {
        findMany: async (input) => {
          query = input;
          return [];
        },
      },
    },
  });

  assert.deepEqual(result, []);
  assert.deepEqual(query.where, {
    organizationId: "org-1",
    workspaceId: "workspace-1",
  });
  assert.equal(query.take, 100);
});

test("list maps safe workflow fields and omits storage keys", async () => {
  let query;
  const result = await listSigningEnvelopes({
    organizationId: "org-1",
    prismaClient: {
      signingEnvelope: {
        findMany: async (input) => {
          query = input;
          return [{
          id: "env-1",
          reference: "DF-SIGN-1",
          title: "Service Agreement",
          status: "SIGNED",
          documentSizeBytes: 1234n,
          finalStorageKey: "private/final.pdf",
          finalSha256: "abc123",
          finalisedAt: new Date("2026-12-07T09:00:00Z"),
          participants: [{
            id: "participant-1",
            name: "Signer One",
            email: "signer@example.com",
            signingOrder: 1,
            status: "CLOSED",
            signedAt: new Date("2026-12-07T08:00:00Z"),
            deliveries: [{ id: "delivery-1", status: "SENT" }],
          }],
          deliveries: [{
            id: "delivery-1",
            status: "SENT",
            purpose: "FINAL_DISTRIBUTION",
            recipientParticipantId: "participant-1",
            recipientEmail: "signer@example.com",
          }],
          filingRecord: {
            status: "FILED",
            filingReference: "CAC-2026-001",
            filingDestination: "CAC",
            notes: null,
            submittedAt: new Date("2026-12-10T05:00:00Z"),
            filedAt: new Date("2026-12-10T05:30:00Z"),
            evidenceStorageKey: "org/org-1/signing/filing-evidence/env-1/evidence.pdf",
            evidenceSha256: "a".repeat(64),
          },
          }];
        },
      },
    },
  });

  assert.equal(result[0].documentSizeBytes, "1234");
  assert.equal(result[0].finalDocumentAvailable, true);
  assert.equal(result[0].participants[0].status, "CLOSED");
  assert.equal(result[0].deliveries[0].status, "SENT");
  assert.equal(query.select.deliveries.select.recipientParticipantId, true);
  assert.equal(query.select.deliveries.select.purpose, true);
  assert.equal(result[0].filingRecord.status, "FILED");
  assert.equal(result[0].filingRecord.evidenceAvailable, true);
  assert.equal("evidenceStorageKey" in result[0].filingRecord, false);
  assert.equal("evidenceSha256" in result[0].filingRecord, false);
  assert.equal(query.select.filingRecord.select.evidenceStorageKey, true);
  assert.equal(query.select.filingRecord.select.evidenceSha256, true);
  assert.equal("finalStorageKey" in result[0], false);
  assert.equal("documentStorageKey" in result[0], false);
});

test("list does not claim final document availability without complete metadata", async () => {
  const result = await listSigningEnvelopes({
    organizationId: "org-1",
    prismaClient: {
      signingEnvelope: {
        findMany: async () => [{
          id: "env-2",
          documentSizeBytes: 10n,
          finalStorageKey: "private/final.pdf",
          finalSha256: null,
          finalisedAt: null,
          participants: [],
          deliveries: [],
          filingRecord: null,
        }],
      },
    },
  });

  assert.equal(result[0].finalDocumentAvailable, false);
});

test("list requires organisation context", async () => {
  await assert.rejects(
    () => listSigningEnvelopes({ organizationId: null }),
    { statusCode: 400 }
  );
});
test("list does not expose filing evidence availability before filing is complete", async () => {
  const result = await listSigningEnvelopes({
    organizationId: "org-1",
    prismaClient: {
      signingEnvelope: {
        findMany: async () => [{
          id: "env-pending",
          documentSizeBytes: 10n,
          participants: [],
          deliveries: [],
          filingRecord: {
            status: "PENDING",
            evidenceStorageKey: "org/org-1/signing/filing-evidence/env-pending/evidence.pdf",
            evidenceSha256: "a".repeat(64),
          },
        }],
      },
    },
  });

  assert.equal(result[0].filingRecord.evidenceAvailable, false);
  assert.equal("evidenceStorageKey" in result[0].filingRecord, false);
  assert.equal("evidenceSha256" in result[0].filingRecord, false);
});
