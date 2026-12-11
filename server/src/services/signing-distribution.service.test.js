import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

import {
  distributeCompletedSigningAgreement,
  retryFailedSigningDelivery,
  loadAndVerifyFinalPdfToFile,
} from "./signing-distribution.service.js";

const NOW = new Date("2026-12-07T09:00:00.000Z");
const PDF = Buffer.from("%PDF-1.7\nCompleted DiraFlow agreement\n%%EOF\n");

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function createHarness(options = {}) {
  const participants = [
    {
      id: "participant-1",
      name: "First Signer",
      email: "first@example.test",
      signingOrder: 1,
      status: "CLOSED",
      signedAt: new Date("2026-12-06T10:00:00.000Z"),
    },
    {
      id: "participant-2",
      name: "Second Signer",
      email: "second@example.test",
      signingOrder: 2,
      status: "CLOSED",
      signedAt: new Date("2026-12-06T11:00:00.000Z"),
    },
  ];

  const envelope = {
    id: "envelope-1",
    organizationId: "org-1",
    reference: "AGR-TEST-001",
    title: "Test Agreement",
    status: "SIGNED",
    finalStorageKey: "org/org-1/signing/final/envelope-1/final.pdf",
    finalSha256: options.checksum || sha256(PDF),
    finalisedAt: new Date("2026-12-06T11:05:00.000Z"),
    participants,
  };

  const state = {
    envelope,
    participants,
    deliveries: [],
    events: [],
    sentEmails: [],
    transactionCalls: 0,
  };

  let nextId = 1;

  const prismaClient = {
    signingEnvelope: {
      findFirst: async ({ where }) =>
        where.id === envelope.id &&
        where.organizationId === envelope.organizationId
          ? envelope
          : null,
    },

    documentDelivery: {
      findFirst: async ({ where }) =>
        state.deliveries.find(
          (item) =>
            item.envelopeId === where.envelopeId &&
            item.purpose === where.purpose &&
            item.recipientParticipantId === where.recipientParticipantId
        ) || null,

      create: async ({ data }) => {
        const delivery = {
          id: `delivery-${nextId++}`,
          attemptCount: 0,
          ...data,
        };
        state.deliveries.push(delivery);
        return delivery;
      },

      updateMany: async ({ where, data }) => {
        const delivery = state.deliveries.find(
          (item) => item.id === where.id && item.status === where.status
        );

        if (!delivery) return { count: 0 };

        const updateData = { ...data };

        if (data.attemptCount?.increment) {
          delete updateData.attemptCount;
          delivery.attemptCount =
            (delivery.attemptCount || 0) + data.attemptCount.increment;
        }

        Object.assign(delivery, updateData);

        return { count: 1 };
      },

      findUnique: async ({ where }) =>
        state.deliveries.find((item) => item.id === where.id) || null,

      update: async ({ where, data }) => {
        const delivery = state.deliveries.find(
          (item) => item.id === where.id
        );

        if (!delivery) throw new Error("Delivery not found.");

        Object.assign(delivery, data);
        return delivery;
      },
    },

    signingWorkflowEvent: {
      create: async ({ data }) => {
        state.events.push(data);
        return data;
      },
    },

    $transaction: async (callback) => {
      state.transactionCalls += 1;
      return callback(prismaClient);
    },
  };

  const storageDownloader = async ({ key, filePath }) => {
    assert.equal(key, envelope.finalStorageKey);
    await writeFile(filePath, PDF);

    return {
      key,
      filePath,
      sizeBytes: PDF.length,
      contentType: "application/pdf",
    };
  };

  const sendEmail = async (input) => {
    state.sentEmails.push(input);

    if (options.failRecipient === input.to) {
      throw new Error("Simulated SMTP failure.");
    }

    return {
      messageId: `smtp-${state.sentEmails.length}`,
      accepted: true,
    };
  };

  return {
    state,
    prismaClient,
    storageDownloader,
    sendEmail,
  };
}

function distribute(harness, overrides = {}) {
  return distributeCompletedSigningAgreement({
    organizationId: "org-1",
    envelopeId: "envelope-1",
    distributedById: "admin-1",
    prismaClient: harness.prismaClient,
    storageDownloader: harness.storageDownloader,
    sendEmail: harness.sendEmail,
    now: () => NOW,
    ...overrides,
  });
}

test("distributes the verified completed PDF to every recorded signatory", async () => {
  const harness = createHarness();

  const result = await distribute(harness);

  assert.equal(result.success, true);
  assert.equal(result.envelopeStatus, "SIGNED");
  assert.equal(result.recipientCount, 2);
  assert.equal(result.sentCount, 2);
  assert.equal(result.failedCount, 0);
  assert.equal(result.pendingCount, 0);

  assert.equal(harness.state.sentEmails.length, 2);

  for (const email of harness.state.sentEmails) {
    assert.equal(email.organizationId, "org-1");
    assert.equal(email.attachments.length, 1);
    assert.equal(email.attachments[0].filename, "AGR-TEST-001-signed.pdf");
    assert.equal(email.attachments[0].contentType, "application/pdf");
    assert.deepEqual(email.attachments[0].content, PDF);
  }

  assert.deepEqual(
    harness.state.sentEmails.map((email) => email.to),
    ["first@example.test", "second@example.test"]
  );

  assert.equal(harness.state.deliveries.length, 2);
  assert.ok(
    harness.state.deliveries.every(
      (delivery) =>
        delivery.status === "SENT" &&
        delivery.attemptCount === 1 &&
        delivery.sentAt.getTime() === NOW.getTime()
    )
  );

  assert.equal(harness.state.envelope.status, "SIGNED");
  assert.ok(
    harness.state.participants.every(
      (participant) => participant.status === "CLOSED"
    )
  );

  assert.equal(
    harness.state.events.filter(
      (event) => event.eventType === "FINAL_DISTRIBUTION_QUEUED"
    ).length,
    2
  );
  assert.equal(
    harness.state.events.filter(
      (event) => event.eventType === "FINAL_DISTRIBUTION_SENT"
    ).length,
    2
  );
});

test("does not resend deliveries already accepted by SMTP", async () => {
  const harness = createHarness();

  const first = await distribute(harness);
  const second = await distribute(harness);

  assert.equal(first.sentCount, 2);
  assert.equal(second.sentCount, 2);
  assert.equal(harness.state.sentEmails.length, 2);
  assert.equal(harness.state.deliveries.length, 2);
  assert.ok(
    harness.state.deliveries.every(
      (delivery) => delivery.attemptCount === 1
    )
  );
});

test("records a recipient failure and continues with other signatories", async () => {
  const harness = createHarness({
    failRecipient: "first@example.test",
  });

  const result = await distribute(harness);

  assert.equal(result.success, false);
  assert.equal(result.recipientCount, 2);
  assert.equal(result.failedCount, 1);
  assert.equal(result.sentCount, 1);
  assert.equal(result.pendingCount, 0);
  assert.equal(harness.state.sentEmails.length, 2);

  const failed = harness.state.deliveries.find(
    (item) => item.recipientEmail === "first@example.test"
  );
  const sent = harness.state.deliveries.find(
    (item) => item.recipientEmail === "second@example.test"
  );

  assert.equal(failed.status, "FAILED");
  assert.equal(failed.attemptCount, 1);
  assert.equal(failed.lastError, "The completed agreement email could not be sent.");
  assert.ok(failed.failedAt instanceof Date);

  assert.equal(sent.status, "SENT");
  assert.equal(sent.attemptCount, 1);

  assert.ok(
    harness.state.events.some(
      (event) => event.eventType === "FINAL_DISTRIBUTION_FAILED"
    )
  );
});

test("rejects an agreement that is not fully signed", async () => {
  const harness = createHarness();
  harness.state.envelope.status = "AWAITING_SIGNATURES";

  await assert.rejects(
    distribute(harness),
    (error) => error.statusCode === 409
  );

  assert.equal(harness.state.sentEmails.length, 0);
  assert.equal(harness.state.deliveries.length, 0);
});

test("rejects a signatory whose signing task is not closed", async () => {
  const harness = createHarness();
  harness.state.participants[1].status = "PENDING";

  await assert.rejects(
    distribute(harness),
    (error) => error.statusCode === 409
  );

  assert.equal(harness.state.sentEmails.length, 0);
});

test("rejects a final PDF whose checksum does not match the recorded evidence", async () => {
  const harness = createHarness({
    checksum: "0".repeat(64),
  });

  await assert.rejects(
    distribute(harness),
    (error) => error.statusCode === 409
  );

  assert.equal(harness.state.sentEmails.length, 0);
  assert.equal(harness.state.deliveries.length, 0);
});

test("does not resend a delivery already in SENDING state", async () => {
  const harness = createHarness();

  harness.state.deliveries.push({
    id: "delivery-existing",
    envelopeId: "envelope-1",
    purpose: "FINAL_DISTRIBUTION",
    recipientParticipantId: "participant-1",
    recipientName: "First Signer",
    recipientEmail: "first@example.test",
    status: "SENDING",
    attemptCount: 1,
  });

  const result = await distribute(harness);

  assert.equal(harness.state.sentEmails.length, 1);
  assert.equal(
    harness.state.deliveries.find(
      (item) => item.id === "delivery-existing"
    ).status,
    "SENDING"
  );
  assert.equal(result.pendingCount, 1);
  assert.equal(result.sentCount, 1);
});

test("stream-verifies the final PDF and retains it until explicit cleanup", async () => {
  const verified = await loadAndVerifyFinalPdfToFile({
    envelope: {
      finalStorageKey: "test/final.pdf",
      finalSha256: sha256(PDF),
    },
    downloader: async ({ key, filePath }) => {
      assert.equal(key, "test/final.pdf");
      await writeFile(filePath, PDF);

      return {
        key,
        filePath,
        sizeBytes: PDF.length,
        contentType: "application/pdf",
      };
    },
  });

  assert.equal(verified.sizeBytes, PDF.length);
  assert.deepEqual(await readFile(verified.filePath), PDF);

  await verified.cleanup();

  await assert.rejects(readFile(verified.filePath));
});

test("stream verification rejects a checksum mismatch and removes its temporary file", async () => {
  let downloadedPath;

  await assert.rejects(
    loadAndVerifyFinalPdfToFile({
      envelope: {
        finalStorageKey: "test/final.pdf",
        finalSha256: "0".repeat(64),
      },
      downloader: async ({ filePath }) => {
        downloadedPath = filePath;
        await writeFile(filePath, PDF);

        return {
          filePath,
          sizeBytes: PDF.length,
          contentType: "application/pdf",
        };
      },
    }),
    /checksum/
  );

  assert.ok(downloadedPath);
  await assert.rejects(readFile(downloadedPath));
});

test("large final PDFs are emailed with a hashed, expiring secure access link", async () => {
  const harness = createHarness();

  const result = await distribute(harness, {
    maxAttachmentBytes: 1,
    publicBaseUrl: "https://signing.example.test",
  });

  assert.equal(result.sentCount, 2);
  assert.equal(harness.state.sentEmails.length, 2);

  for (const email of harness.state.sentEmails) {
    assert.equal(email.attachments, undefined);
    assert.match(
      email.text,
      /Email verification is required before downloading/
    );
    assert.match(
      email.text,
      /https:\/\/signing\.example\.test\/api\/signing\/public\/deliveries\/delivery-\d+\/access\?token=[A-Za-z0-9_-]+/
    );
  }

  for (const delivery of harness.state.deliveries) {
    assert.equal(delivery.status, "SENT");
    assert.match(delivery.accessLinkTokenHash, /^[a-f0-9]{64}$/);
    assert.equal(
      delivery.accessLinkExpiresAt.getTime(),
      NOW.getTime() + 7 * 24 * 60 * 60 * 1000
    );

    const email = harness.state.sentEmails.find(
      (item) => item.to === delivery.recipientEmail
    );
    const token = email.text.match(/[?&]token=([A-Za-z0-9_-]+)/)?.[1];

    assert.ok(token);
    assert.equal(
      createHash("sha256").update(token, "utf8").digest("hex"),
      delivery.accessLinkTokenHash
    );
    assert.ok(!email.text.includes(delivery.accessLinkTokenHash));
  }
});

test("large-file SMTP failure invalidates that recipient's access link", async () => {
  const harness = createHarness({
    failRecipient: "first@example.test",
  });

  const result = await distribute(harness, {
    maxAttachmentBytes: 1,
    publicBaseUrl: "https://signing.example.test",
  });

  assert.equal(result.failedCount, 1);
  assert.equal(result.sentCount, 1);

  const failed = harness.state.deliveries.find(
    (item) => item.recipientEmail === "first@example.test"
  );
  const sent = harness.state.deliveries.find(
    (item) => item.recipientEmail === "second@example.test"
  );

  assert.equal(failed.status, "FAILED");
  assert.equal(failed.accessLinkTokenHash, null);
  assert.equal(failed.accessLinkExpiresAt, null);

  assert.equal(sent.status, "SENT");
  assert.match(sent.accessLinkTokenHash, /^[a-f0-9]{64}$/);
  assert.ok(sent.accessLinkExpiresAt instanceof Date);
});

test("retries only the selected FAILED final-distribution delivery", async () => {
  const harness = createHarness();

  harness.state.deliveries.push(
    {
      id: "delivery-failed",
      envelopeId: "envelope-1",
      purpose: "FINAL_DISTRIBUTION",
      recipientParticipantId: "participant-1",
      recipientName: "First Signer",
      recipientEmail: "first@example.test",
      status: "FAILED",
      attemptCount: 2,
      failedAt: NOW,
      lastError: "Previous SMTP failure",
    },
    {
      id: "delivery-other",
      envelopeId: "envelope-1",
      purpose: "FINAL_DISTRIBUTION",
      recipientParticipantId: "participant-2",
      recipientName: "Second Signer",
      recipientEmail: "second@example.test",
      status: "QUEUED",
      attemptCount: 0,
    }
  );

  const result = await retryFailedSigningDelivery({
    organizationId: "org-1",
    envelopeId: "envelope-1",
    deliveryId: "delivery-failed",
    distributedById: "admin-1",
    prismaClient: harness.prismaClient,
    storageDownloader: harness.storageDownloader,
    sendEmail: harness.sendEmail,
    now: () => NOW,
  });

  const retried = harness.state.deliveries.find(
    (item) => item.id === "delivery-failed"
  );
  const untouched = harness.state.deliveries.find(
    (item) => item.id === "delivery-other"
  );

  assert.equal(result.success, true);
  assert.equal(result.recipientCount, 1);
  assert.equal(result.sentCount, 1);
  assert.equal(harness.state.sentEmails.length, 1);
  assert.equal(harness.state.sentEmails[0].to, "first@example.test");
  assert.equal(retried.status, "SENT");
  assert.equal(retried.attemptCount, 3);
  assert.equal(retried.failedAt, null);
  assert.equal(retried.lastError, null);
  assert.equal(untouched.status, "QUEUED");
  assert.equal(untouched.attemptCount, 0);
  assert.ok(
    harness.state.events.some(
      (event) => event.eventType === "FINAL_DISTRIBUTION_RETRY_QUEUED"
    )
  );
});

test("refuses to retry a delivery that is not FAILED", async () => {
  const harness = createHarness();

  harness.state.deliveries.push({
    id: "delivery-sent",
    envelopeId: "envelope-1",
    purpose: "FINAL_DISTRIBUTION",
    recipientParticipantId: "participant-1",
    recipientName: "First Signer",
    recipientEmail: "first@example.test",
    status: "SENT",
    attemptCount: 1,
  });

  await assert.rejects(
    retryFailedSigningDelivery({
      organizationId: "org-1",
      envelopeId: "envelope-1",
      deliveryId: "delivery-sent",
      distributedById: "admin-1",
      prismaClient: harness.prismaClient,
      storageDownloader: harness.storageDownloader,
      sendEmail: harness.sendEmail,
      now: () => NOW,
    }),
    (error) => error.statusCode === 409
  );

  assert.equal(harness.state.sentEmails.length, 0);
  assert.equal(harness.state.deliveries[0].status, "SENT");
});
