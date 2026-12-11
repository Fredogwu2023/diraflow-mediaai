import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";

import {
  prepareSigningDeliveryDownload,
} from "./signing-delivery-download.service.js";

const NOW = new Date("2026-12-07T09:00:00.000Z");
const TOKEN = "verified-download-token-0123456789-abcdef";
const PDF = Buffer.from("%PDF-1.7\nDiraFlow verified agreement\n%%EOF\n");

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function createHarness(options = {}) {
  const envelope = {
    id: "envelope-1",
    organizationId: "org-1",
    reference: "AGR-001",
    title: "Test Agreement",
    status: "SIGNED",
    finalStorageKey: "org/org-1/signing/final/envelope-1/final.pdf",
    finalSha256: options.badChecksum ? "a".repeat(64) : sha256(PDF),
  };

  const delivery = {
    id: "delivery-1",
    envelopeId: envelope.id,
    purpose: options.purpose || "FINAL_DISTRIBUTION",
    status: options.deliveryStatus || "SENT",
    accessLinkTokenHash: "a".repeat(64),
    accessLinkExpiresAt: new Date(NOW.getTime() + 60 * 60 * 1000),
    envelope,
  };

  const challenge = {
    id: "challenge-1",
    deliveryId: delivery.id,
    status: "VERIFIED",
    accessTokenHash: sha256(TOKEN),
    accessExpiresAt: new Date(NOW.getTime() + 15 * 60 * 1000),
    downloadedAt: null,
  };

  const state = {
    delivery,
    challenge,
    events: [],
    transactionCount: 0,
  };

  const tx = {
    documentDelivery: {
      findUnique: async ({ where }) =>
        where.id === delivery.id ? delivery : null,
    },

    documentDeliveryAccessChallenge: {
      updateMany: async ({ where, data }) => {
        const matches =
          challenge.deliveryId === where.deliveryId &&
          challenge.status === where.status &&
          challenge.accessTokenHash === where.accessTokenHash &&
          challenge.downloadedAt === where.downloadedAt &&
          challenge.accessExpiresAt > where.accessExpiresAt.gt;

        if (!matches) return { count: 0 };

        Object.assign(challenge, data);
        return { count: 1 };
      },
    },

    documentDeliveryAccessEvent: {
      create: async ({ data }) => {
        state.events.push(data);
        return data;
      },
    },
  };

  const prismaClient = {
    $transaction: async (callback) => {
      state.transactionCount += 1;
      return callback(tx);
    },

    documentDeliveryAccessEvent: {
      create: async ({ data }) => {
        state.events.push(data);
        return data;
      },
    },
  };

  const storageDownloader = async ({ filePath }) => {
    await writeFile(filePath, PDF);
    return {
      filePath,
      sizeBytes: PDF.length,
      contentType: "application/pdf",
    };
  };

  return {
    state,
    prismaClient,
    storageDownloader,
    envelope,
  };
}

async function prepare(harness, overrides = {}) {
  return prepareSigningDeliveryDownload({
    deliveryId: "delivery-1",
    downloadToken: TOKEN,
    prismaClient: harness.prismaClient,
    storageDownloader: harness.storageDownloader,
    now: NOW,
    ...overrides,
  });
}

test("authorises a final distribution and returns a verified temporary PDF", async () => {
  const harness = createHarness();
  const result = await prepare(harness);

  assert.equal(result.deliveryId, "delivery-1");
  assert.equal(result.reference, "AGR-001");
  assert.equal(result.title, "Test Agreement");
  assert.equal(result.sizeBytes, PDF.length);
  assert.equal(result.directory.length > 0, true);
  assert.equal(harness.state.challenge.downloadedAt.getTime(), NOW.getTime());
  assert.equal(harness.state.challenge.accessTokenHash, null);
  assert.equal(harness.state.challenge.accessExpiresAt, null);
  assert.ok(
    harness.state.events.some(
      (event) => event.eventType === "DOWNLOAD_AUTHORISED"
    )
  );

  await result.cleanup();
});

test("rejects replay after the one-time download token is consumed", async () => {
  const harness = createHarness();
  const first = await prepare(harness);
  await first.cleanup();

  await assert.rejects(
    () => prepare(harness),
    (error) => error.statusCode === 401
  );

  assert.equal(
    harness.state.events.filter(
      (event) => event.eventType === "DOWNLOAD_AUTHORISED"
    ).length,
    1
  );
});

test("rejects a wrong download token without consuming the valid token", async () => {
  const harness = createHarness();

  await assert.rejects(
    () => prepare(harness, {
      downloadToken: "different-download-token-0123456789",
    }),
    (error) => error.statusCode === 401
  );

  assert.equal(harness.state.challenge.downloadedAt, null);
  assert.notEqual(harness.state.challenge.accessTokenHash, null);
});

test("rejects a delivery outside final distribution", async () => {
  const harness = createHarness({ purpose: "SIGNING_INVITATION" });

  await assert.rejects(
    () => prepare(harness),
    (error) => error.statusCode === 410
  );

  assert.equal(harness.state.challenge.downloadedAt, null);
});

test("rejects a delivery that is no longer sent or delivered", async () => {
  const harness = createHarness({ deliveryStatus: "FAILED" });

  await assert.rejects(
    () => prepare(harness),
    (error) => error.statusCode === 410
  );

  assert.equal(harness.state.challenge.downloadedAt, null);
});

test("consumes and audits authorisation when final PDF checksum verification fails", async () => {
  const harness = createHarness({ badChecksum: true });

  await assert.rejects(
    () => prepare(harness),
    (error) => error.statusCode === 409
  );

  assert.ok(harness.state.challenge.downloadedAt instanceof Date);
  assert.equal(harness.state.challenge.accessTokenHash, null);
  assert.ok(
    harness.state.events.some(
      (event) => event.eventType === "DOWNLOAD_AUTHORISED"
    )
  );
  assert.ok(
    harness.state.events.some(
      (event) => event.eventType === "DOWNLOAD_FAILED"
    )
  );
});

test("rejects malformed download authorisation before opening a transaction", async () => {
  const harness = createHarness();

  await assert.rejects(
    () => prepare(harness, { downloadToken: "short" }),
    (error) => error.statusCode === 400
  );

  assert.equal(harness.state.transactionCount, 0);
});
