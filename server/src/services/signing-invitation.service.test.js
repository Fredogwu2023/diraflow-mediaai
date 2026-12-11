import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createSigningInvitation } from "./signing-invitation.service.js";

function makeDatabase({
  envelopeOverrides = {},
  existingInvitation = null,
} = {}) {
  const calls = {
    invitationsCreated: [],
    invitationsUpdated: [],
    deliveriesCreated: [],
    deliveriesUpdated: [],
    participantUpdates: [],
    envelopeUpdates: [],
    workflowEvents: [],
    transactions: 0,
  };

  const envelope = {
    id: "envelope-1",
    organizationId: "org-1",
    actorId: null,
    status: "DRAFT",
    title: "Service Agreement",
    participants: [
      {
        id: "participant-1",
        name: "First Signer",
        email: "first@example.com",
        signingOrder: 1,
        status: "PENDING",
      },
      {
        id: "participant-2",
        name: "Second Signer",
        email: "second@example.com",
        signingOrder: 2,
        status: "PENDING",
      },
    ],
    ...envelopeOverrides,
  };

  const db = {
    signingEnvelope: {
      async findFirst(args) {
        assert.equal(args.where.id, "envelope-1");
        assert.equal(args.where.organizationId, "org-1");
        return envelope;
      },
      async update(args) {
        calls.envelopeUpdates.push(args);
        return args;
      },
    },
    signingInvitation: {
      async findFirst() {
        return existingInvitation;
      },
      async updateMany(args) {
        calls.invitationsUpdated.push(args);
        return { count: 0 };
      },
      async create(args) {
        calls.invitationsCreated.push(args);
        return {
          id: "invitation-1",
          ...args.data,
        };
      },
      async update(args) {
        calls.invitationsUpdated.push(args);
        return args;
      },
    },
    documentDelivery: {
      async create(args) {
        calls.deliveriesCreated.push(args);
        return {
          id: "delivery-1",
          ...args.data,
        };
      },
      async update(args) {
        calls.deliveriesUpdated.push(args);
        return args;
      },
    },
    signingParticipant: {
      async update(args) {
        calls.participantUpdates.push(args);
        return args;
      },
    },
    signingWorkflowEvent: {
      async create(args) {
        calls.workflowEvents.push(args);
        return { id: `workflow-${calls.workflowEvents.length}` };
      },
    },
    async $transaction(callback) {
      calls.transactions += 1;
      return callback(db);
    },
  };

  return { db, calls };
}

const baseInput = {
  organizationId: "org-1",
  envelopeId: "envelope-1",
  invitedById: "admin-1",
  publicBaseUrl: "https://diraflow-mediaai.vercel.app/",
  now: new Date("2026-12-03T12:00:00.000Z"),
};

test("creates and emails an invitation to only the first eligible signatory", async () => {
  const { db, calls } = makeDatabase();
  let emailMessage;

  const result = await createSigningInvitation({
    ...baseInput,
    prismaClient: db,
    sendEmail: async (message) => {
      emailMessage = message;
      return { messageId: "smtp-message-1" };
    },
  });

  assert.equal(result.deliveryStatus, "SENT");
  assert.equal(result.participantId, "participant-1");
  assert.equal(result.recipientEmail, "first@example.com");
  assert.equal(result.expiresAt.toISOString(), "2026-12-10T12:00:00.000Z");

  assert.equal(calls.invitationsCreated.length, 1);
  assert.equal(
    calls.invitationsCreated[0].data.participantId,
    "participant-1"
  );

  const storedHash = calls.invitationsCreated[0].data.tokenHash;
  assert.match(storedHash, /^[0-9a-f]{64}$/);
  assert.equal(emailMessage.to, "first@example.com");
  assert.match(emailMessage.text, /https:\/\/diraflow-mediaai\.vercel\.app\/\?sign=/);
  assert.equal(emailMessage.text.includes(storedHash), false);

  assert.equal(calls.deliveriesCreated[0].data.purpose, "SIGNING_INVITATION");
  assert.equal(calls.participantUpdates[0].data.status, "INVITED");
  assert.equal(calls.envelopeUpdates[0].data.status, "AWAITING_SIGNATURES");
  assert.equal(calls.deliveriesUpdated[0].data.status, "SENT");
  assert.equal(calls.workflowEvents[0].data.eventType, "SIGNING_INVITATION_CREATED");

  assert.equal("token" in result, false);
  assert.equal("invitationToken" in result, false);
});

test("revokes the invitation and records failed delivery when SMTP sending fails", async () => {
  const { db, calls } = makeDatabase();

  await assert.rejects(
    createSigningInvitation({
      ...baseInput,
      prismaClient: db,
      sendEmail: async () => {
        throw new Error("SMTP connection failed");
      },
    }),
    (error) => error.statusCode === 502
  );

  assert.equal(calls.invitationsCreated.length, 1);
  assert.equal(calls.invitationsUpdated.length, 2);

  const revocation = calls.invitationsUpdated.find(
    (item) => item.where?.id === "invitation-1" && item.data?.revokedAt
  );

  assert.ok(revocation);
  assert.equal(revocation.where.id, "invitation-1");

  assert.equal(calls.deliveriesUpdated.length, 1);
  assert.equal(calls.deliveriesUpdated[0].data.status, "FAILED");
  assert.equal(
    calls.deliveriesUpdated[0].data.lastError,
    "Signing invitation email could not be sent."
  );

  assert.equal(
    calls.workflowEvents.some(
      (event) => event.data.eventType === "SIGNING_INVITATION_EMAIL_FAILED"
    ),
    true
  );
});

test("does not invite the next signatory before the previous one completes", async () => {
  const { db, calls } = makeDatabase({
    envelopeOverrides: {
      participants: [
        {
          id: "participant-1",
          name: "First Signer",
          email: "first@example.com",
          signingOrder: 1,
          status: "INVITED",
        },
        {
          id: "participant-2",
          name: "Second Signer",
          email: "second@example.com",
          signingOrder: 2,
          status: "PENDING",
        },
      ],
    },
  });

  const result = await createSigningInvitation({
    ...baseInput,
    prismaClient: db,
    sendEmail: async () => ({ messageId: "replacement-invitation" }),
  });

  assert.equal(result.participantId, "participant-1");
  assert.equal(result.recipientEmail, "first@example.com");
  assert.equal(calls.invitationsCreated.length, 1);
  assert.equal(
    calls.invitationsCreated[0].data.participantId,
    "participant-1"
  );
  assert.equal(calls.deliveriesCreated.length, 1);
});

test("blocks public invitations for Actor-linked envelopes", async () => {
  const { db, calls } = makeDatabase({
    envelopeOverrides: {
      actorId: "actor-1",
    },
  });

  await assert.rejects(
    createSigningInvitation({
      ...baseInput,
      prismaClient: db,
      sendEmail: async () => ({ messageId: "should-not-send" }),
    }),
    (error) => error.statusCode === 409
  );

  assert.equal(calls.invitationsCreated.length, 0);
  assert.equal(calls.deliveriesCreated.length, 0);
});

test("rejects an already active invitation for the current signatory", async () => {
  const { db, calls } = makeDatabase({
    existingInvitation: {
      id: "existing-invitation",
      expiresAt: new Date("2026-12-08T12:00:00.000Z"),
      usedAt: null,
      revokedAt: null,
    },
  });

  await assert.rejects(
    createSigningInvitation({
      ...baseInput,
      prismaClient: db,
      sendEmail: async () => ({ messageId: "should-not-send" }),
    }),
    (error) => error.statusCode === 409
  );

  assert.equal(calls.invitationsCreated.length, 0);
  assert.equal(calls.deliveriesCreated.length, 0);
});