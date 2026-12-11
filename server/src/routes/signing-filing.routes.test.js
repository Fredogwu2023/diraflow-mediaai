import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createSigningFilingStartHandler,
  createSigningFilingCompleteHandler,
  createSigningFilingEvidenceDownloadHandler,
} from "./signing-filing.routes.js";

function createResponse() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

function createRequest() {
  return {
    organizationId: "org-1",
    user: { id: "admin-1" },
    params: { envelopeId: "envelope-1" },
    body: {
      filingReference: "CAC/12345",
      filingDestination: "Corporate Affairs Commission",
      notes: "Manual filing completed.",
    },
  };
}

test("filing start passes authenticated organisation and admin context", async () => {
  const response = createResponse();
  let received;

  const handler = createSigningFilingStartHandler({
    prismaClient: { marker: true },
    start: async (input) => {
      received = input;
      return { status: "IN_PROGRESS" };
    },
  });

  await handler(createRequest(), response);

  assert.equal(received.organizationId, "org-1");
  assert.equal(received.envelopeId, "envelope-1");
  assert.equal(received.startedById, "admin-1");
  assert.deepEqual(received.prismaClient, { marker: true });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.success, true);
});

test("filing start maps service conflicts to HTTP 409", async () => {
  const response = createResponse();
  const error = new Error("Distribution is incomplete.");
  error.code = "DISTRIBUTION_INCOMPLETE";

  const handler = createSigningFilingStartHandler({
    start: async () => {
      throw error;
    },
  });

  await handler(createRequest(), response);

  assert.equal(response.statusCode, 409);
  assert.equal(response.body.code, "DISTRIBUTION_INCOMPLETE");
});

test("filing completion passes the disk-backed evidence and filing details", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "filing-route-test-"));
  const filePath = path.join(directory, "evidence.pdf");
  await writeFile(filePath, "%PDF-test");

  try {
    const response = createResponse();
    const request = createRequest();
    request.file = {
      path: filePath,
      mimetype: "application/pdf",
      size: 9,
    };

    let received;
    const handler = createSigningFilingCompleteHandler({
      prismaClient: { marker: true },
      complete: async (input) => {
        received = input;
        return { status: "FILED" };
      },
    });

    await handler(request, response);

    assert.equal(received.organizationId, "org-1");
    assert.equal(received.envelopeId, "envelope-1");
    assert.equal(received.filedById, "admin-1");
    assert.equal(received.filingReference, "CAC/12345");
    assert.equal(received.filingDestination, "Corporate Affairs Commission");
    assert.equal(received.notes, "Manual filing completed.");
    assert.equal(received.evidenceDocument.path, filePath);
    assert.deepEqual(received.prismaClient, { marker: true });
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.success, true);

    await assert.rejects(readFile(filePath));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("filing completion rejects missing evidence", async () => {
  const response = createResponse();
  const handler = createSigningFilingCompleteHandler({
    complete: async () => {
      assert.fail("Service must not run without evidence.");
    },
  });

  await handler(createRequest(), response);

  assert.equal(response.statusCode, 400);
  assert.equal(response.body.code, "INVALID_EVIDENCE");
});

test("unexpected filing errors return a safe HTTP 500 response", async () => {
  const response = createResponse();
  const originalError = console.error;
  console.error = () => {};

  try {
    const handler = createSigningFilingStartHandler({
      start: async () => {
        throw new Error("Sensitive internal database detail.");
      },
    });

    await handler(createRequest(), response);
  } finally {
    console.error = originalError;
  }

  assert.equal(response.statusCode, 500);
  assert.doesNotMatch(response.body.message, /database detail/i);
});
function createDownloadResponse() {
  const response = createResponse();
  response.headersSent = false;
  response.download = (filePath, filename, callback) => {
    response.downloadedPath = filePath;
    response.downloadedFilename = filename;
    response.downloadCallback = callback;
    response.callbackPromise = callback(null);
    return response;
  };
  return response;
}

test("filing evidence download is organisation-scoped, checksum-verified and cleaned up", async () => {
  const contents = Buffer.from("%PDF-filing-evidence");
  const sha256 = createHash("sha256").update(contents).digest("hex");
  let query;
  let downloadedKey;

  const response = createDownloadResponse();
  const handler = createSigningFilingEvidenceDownloadHandler({
    prismaClient: {
      filingRecord: {
        findFirst: async (input) => {
          query = input;
          return {
            evidenceStorageKey:
              "org/org-1/signing/filing-evidence/envelope-1/evidence.pdf",
            evidenceSha256: sha256,
          };
        },
      },
    },
    download: async ({ key, filePath }) => {
      downloadedKey = key;
      await writeFile(filePath, contents);
    },
  });

  const request = createRequest();
  request.workspaceId = "workspace-1";

  await handler(request, response);
  await response.callbackPromise;

  assert.equal(query.where.envelopeId, "envelope-1");
  assert.equal(query.where.status, "FILED");
  assert.deepEqual(query.where.envelope, {
    organizationId: "org-1",
    workspaceId: "workspace-1",
  });
  assert.equal(downloadedKey,
    "org/org-1/signing/filing-evidence/envelope-1/evidence.pdf");
  assert.equal(response.downloadedFilename, "filing-evidence.pdf");
  assert.equal(response.statusCode, 200);
  await assert.rejects(readFile(response.downloadedPath));
});

test("filing evidence download returns 404 when no filed evidence exists", async () => {
  const response = createResponse();
  let downloadCalled = false;
  let query;

  const handler = createSigningFilingEvidenceDownloadHandler({
    prismaClient: {
      filingRecord: {
        findFirst: async (input) => {
          query = input;
          return null;
        },
      },
    },
    download: async () => {
      downloadCalled = true;
    },
  });

  await handler(createRequest(), response);

  assert.deepEqual(query.where.envelope, { organizationId: "org-1" });
  assert.equal(response.statusCode, 404);
  assert.equal(response.body.success, false);
  assert.equal(downloadCalled, false);
});

test("filing evidence download rejects a checksum mismatch and cleans up", async () => {
  const response = createResponse();
  let downloadedPath;
  const originalError = console.error;
  console.error = () => {};

  try {
    const handler = createSigningFilingEvidenceDownloadHandler({
      prismaClient: {
        filingRecord: {
          findFirst: async () => ({
            evidenceStorageKey:
              "org/org-1/signing/filing-evidence/envelope-1/evidence.pdf",
            evidenceSha256: "a".repeat(64),
          }),
        },
      },
      download: async ({ filePath }) => {
        downloadedPath = filePath;
        await writeFile(filePath, "%PDF-tampered-evidence");
      },
    });

    await handler(createRequest(), response);
  } finally {
    console.error = originalError;
  }

  assert.equal(response.statusCode, 500);
  assert.equal(response.body.success, false);
  assert.equal(response.body.message,
    "The filing evidence could not be downloaded.");
  assert.ok(downloadedPath, "Expected the temporary evidence path to be captured.");
  await assert.rejects(readFile(downloadedPath));
});
