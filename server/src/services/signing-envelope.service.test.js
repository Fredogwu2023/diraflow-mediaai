import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createSigningEnvelope } from "./signing-envelope.service.js";

async function makePdfFile(contents = "%PDF-1.7\nTest agreement") {
  const directory = await mkdtemp(path.join(os.tmpdir(), "diraflow-signing-test-"));
  const filePath = path.join(directory, "agreement.pdf");
  const buffer = Buffer.from(contents);
  await writeFile(filePath, buffer);

  return {
    directory,
    file: {
      path: filePath,
      originalname: "agreement.pdf",
      mimetype: "application/pdf",
      size: buffer.length,
    },
  };
}

function makeStorage(overrides = {}) {
  const calls = {
    upload: [],
    verify: [],
    delete: [],
  };

  return {
    calls,
    async uploadStoredFile(args) {
      calls.upload.push(args);
      if (overrides.uploadStoredFile) {
        return overrides.uploadStoredFile(args);
      }
    },
    async verifyStoredObject(args) {
      calls.verify.push(args);
      if (overrides.verifyStoredObject) {
        return overrides.verifyStoredObject(args);
      }
    },
    async deleteStoredObject(args) {
      calls.delete.push(args);
      if (overrides.deleteStoredObject) {
        return overrides.deleteStoredObject(args);
      }
    },
  };
}

function makeDatabase(overrides = {}) {
  const calls = {
    envelope: [],
    workflow: [],
    users: [],
    organizationMemberships: [],
    workspaceMemberships: [],
  };

  const db = {
    actor: {
      async findFirst() {
        return overrides.actor ?? { id: "actor-1" };
      },
    },
    user: {
      async findFirst(args) {
        calls.users.push(args);

        if (typeof overrides.userLookup === "function") {
          return overrides.userLookup(args);
        }

        if (overrides.user === null) return null;

        return args.where.email.equals === "external@example.com"
          ? null
          : { id: "user-1" };
      },
    },
    organizationMember: {
      async findFirst(args) {
        calls.organizationMemberships.push(args);
        return overrides.organizationMembership === null
          ? null
          : { id: "org-member-1" };
      },
    },
    workspaceMember: {
      async findFirst(args) {
        calls.workspaceMemberships.push(args);
        return overrides.workspaceMembership === null
          ? null
          : { id: "workspace-member-1" };
      },
    },
    signingEnvelope: {
      async create(args) {
        calls.envelope.push(args);
        if (overrides.envelopeCreateError) {
          throw overrides.envelopeCreateError;
        }

        const data = args.data;
        return {
          id: "envelope-1",
          reference: data.reference,
          externalReference: data.externalReference,
          title: data.title,
          description: data.description,
          status: data.status,
          documentFilename: data.documentFilename,
          documentMimeType: data.documentMimeType,
          documentSizeBytes: data.documentSizeBytes,
          documentSha256: data.documentSha256,
          actorId: data.actorId,
          createdAt: new Date("2026-12-03T00:00:00.000Z"),
          participants: data.participants.create.map((participant, index) => ({
            id: `participant-${index + 1}`,
            ...participant,
          })),
        };
      },
    },
    signingWorkflowEvent: {
      async create(args) {
        calls.workflow.push(args);
        return { id: "workflow-1" };
      },
    },
    async $transaction(callback) {
      if (overrides.transactionError) {
        throw overrides.transactionError;
      }

      const result = await callback(db);

      if (overrides.transactionAfterCallbackError) {
        throw overrides.transactionAfterCallbackError;
      }

      return result;
    },
  };

  return { db, calls };
}

test("creates an envelope, stores the document hash and links only verified internal membership", async () => {
  const { directory, file } = await makePdfFile();
  const storage = makeStorage();
  const { db, calls } = makeDatabase();

  try {
    const result = await createSigningEnvelope({
      organizationId: "org-1",
      workspaceId: "workspace-1",
      senderId: "sender-1",
      title: "Actor agreement",
      file,
      participants: [
        { name: "Internal Signer", email: "internal@example.com" },
        { name: "External Signer", email: "external@example.com" },
      ],
      prismaClient: db,
      storageClient: storage,
    });

    assert.equal(result.id, "envelope-1");
    assert.equal(result.status, "DRAFT");
    assert.equal(result.participants.length, 2);
    assert.equal(result.participants[0].signingOrder, 1);
    assert.equal(result.participants[1].signingOrder, 2);
    assert.equal(result.participants[0].userId, "user-1");
    assert.equal(result.participants[1].userId, null);
    assert.match(result.documentSha256, /^[0-9a-f]{64}$/);
    assert.equal(storage.calls.upload.length, 1);
    assert.equal(storage.calls.verify.length, 1);
    assert.equal(storage.calls.delete.length, 0);
    assert.equal(calls.workflow[0].data.eventType, "ENVELOPE_CREATED");
    assert.equal(calls.envelope[0].data.documentStorageKey.includes("agreement.pdf"), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("rejects a file without the PDF signature before storage", async () => {
  const { directory, file } = await makePdfFile("This is not a PDF");
  const storage = makeStorage();
  const { db } = makeDatabase();

  try {
    await assert.rejects(
      createSigningEnvelope({
        organizationId: "org-1",
        senderId: "sender-1",
        title: "Invalid agreement",
        file,
        participants: [{ name: "Signer", email: "signer@example.com" }],
        prismaClient: db,
        storageClient: storage,
      }),
      /valid PDF signature/
    );

    assert.equal(storage.calls.upload.length, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("rejects Actor-linked envelopes without workspace context", async () => {
  const { directory, file } = await makePdfFile();
  const storage = makeStorage();
  const { db } = makeDatabase();

  try {
    await assert.rejects(
      createSigningEnvelope({
        organizationId: "org-1",
        senderId: "sender-1",
        actorId: "actor-1",
        title: "Actor agreement",
        file,
        participants: [{ name: "Signer", email: "signer@example.com" }],
        prismaClient: db,
        storageClient: storage,
      }),
      /requires workspace context/
    );

    assert.equal(storage.calls.upload.length, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("deletes the stored original if the database transaction fails", async () => {
  const { directory, file } = await makePdfFile();
  const storage = makeStorage();
  const { db } = makeDatabase({
    transactionError: new Error("Simulated database failure"),
  });

  try {
    await assert.rejects(
      createSigningEnvelope({
        organizationId: "org-1",
        senderId: "sender-1",
        title: "Agreement",
        file,
        participants: [{ name: "Signer", email: "signer@example.com" }],
        prismaClient: db,
        storageClient: storage,
      }),
      /Simulated database failure/
    );

    assert.equal(storage.calls.upload.length, 1);
    assert.equal(storage.calls.verify.length, 1);
    assert.equal(storage.calls.delete.length, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("does not link an email match without organisation membership", async () => {
  const { directory, file } = await makePdfFile();
  const storage = makeStorage();
  const { db, calls } = makeDatabase({
    organizationMembership: null,
  });

  try {
    const result = await createSigningEnvelope({
      organizationId: "org-1",
      senderId: "sender-1",
      title: "Agreement",
      file,
      participants: [{ name: "Signer", email: "signer@example.com" }],
      prismaClient: db,
      storageClient: storage,
    });

    assert.equal(result.participants[0].userId, null);
    assert.equal(calls.organizationMemberships.length, 1);
    assert.equal(calls.workspaceMemberships.length, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("does not link an email match without workspace membership", async () => {
  const { directory, file } = await makePdfFile();
  const storage = makeStorage();
  const { db, calls } = makeDatabase({
    workspaceMembership: null,
  });

  try {
    const result = await createSigningEnvelope({
      organizationId: "org-1",
      workspaceId: "workspace-1",
      senderId: "sender-1",
      title: "Agreement",
      file,
      participants: [{ name: "Signer", email: "signer@example.com" }],
      prismaClient: db,
      storageClient: storage,
    });

    assert.equal(result.participants[0].userId, null);
    assert.equal(calls.workspaceMemberships.length, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});


test("preserves uploaded documents when the transaction outcome is uncertain", async () => {
  const { directory, file } = await makePdfFile();
  const storage = makeStorage();
  const { db } = makeDatabase({
    transactionAfterCallbackError: new Error("Simulated uncertain commit"),
  });

  try {
    await assert.rejects(
      createSigningEnvelope({
        organizationId: "org-1",
        senderId: "sender-1",
        title: "Agreement",
        file,
        participants: [{ name: "Signer", email: "signer@example.com" }],
        prismaClient: db,
        storageClient: storage,
      }),
      /Simulated uncertain commit/
    );

    assert.equal(storage.calls.upload.length, 1);
    assert.equal(storage.calls.verify.length, 1);
    assert.equal(storage.calls.delete.length, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("cleans up a storage object when upload writes and then throws", async () => {
  const { directory, file } = await makePdfFile();
  const storage = makeStorage({
    uploadStoredFile: async () => {
      throw new Error("Simulated storage write failure");
    },
  });
  const { db } = makeDatabase();

  try {
    await assert.rejects(
      createSigningEnvelope({
        organizationId: "org-1",
        senderId: "sender-1",
        title: "Agreement",
        file,
        participants: [{ name: "Signer", email: "signer@example.com" }],
        prismaClient: db,
        storageClient: storage,
      }),
      /Simulated storage write failure/
    );

    assert.equal(storage.calls.upload.length, 1);
    assert.equal(storage.calls.verify.length, 0);
    assert.equal(storage.calls.delete.length, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});