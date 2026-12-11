import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import {
  createDocumentGovernanceListHandler,
  createDocumentGovernanceDecisionHandler,
  createDocumentGovernanceReturnOtpRequestHandler,
  createDocumentGovernanceReturnOtpVerifyHandler,
  createDocumentGovernanceReturnDownloadHandler,
  createDocumentGovernanceTemplateHandler,
  createDocumentGovernanceTemplateVersionHandler,
  createDocumentGovernanceWorkflowHandler,
  receiveDocumentGovernanceSignature,
} from "./document-governance.routes.js";
import {
  DocumentGovernanceTemplateError,
} from "../services/document-governance-template.service.js";
import { mkdtemp, rm, writeFile, access } from "node:fs/promises";
import {
  DocumentGovernanceWorkflowError,
} from "../services/document-governance-workflow.service.js";
import os from "node:os";
import path from "node:path";

function createResponse() {
  return {
    statusCode: null,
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

test("returns workflows for the authorised organisation and workspace", async () => {
  let received;
  const expected = [{ id: "workflow-1" }];

  const handler = createDocumentGovernanceListHandler({
    list: async (args) => {
      received = args;
      return expected;
    },
  });

  const req = {
    organizationId: "org-1",
    workspaceId: "workspace-1",
  };
  const res = createResponse();

  await handler(req, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    success: true,
    workflows: expected,
    limit: 100,
  });
  assert.deepEqual(received, {
    organizationId: "org-1",
    workspaceId: "workspace-1",
  });
});

test("returns service validation errors without hiding their status", async () => {
  const handler = createDocumentGovernanceListHandler({
    list: async () => {
      const error = new Error(
        "Organisation and workspace context are required."
      );
      error.statusCode = 400;
      throw error;
    },
  });

  const res = createResponse();

  await handler(
    {
      organizationId: null,
      workspaceId: null,
    },
    res
  );

  assert.equal(res.statusCode, 400);
  assert.equal(
    res.body.message,
    "Organisation and workspace context are required."
  );
  assert.equal(res.body.success, false);
});

test("does not expose unexpected internal errors", async () => {
  const originalError = console.error;
  console.error = () => {};

  try {
    const handler = createDocumentGovernanceListHandler({
      list: async () => {
        throw new Error("database password or internal detail");
      },
    });

    const res = createResponse();

    await handler(
      {
        organizationId: "org-1",
        workspaceId: "workspace-1",
      },
      res
    );

    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.body, {
      success: false,
      message: "Document governance workflows could not be loaded.",
    });
    assert.equal(
      JSON.stringify(res.body).includes("database password"),
      false
    );
  } finally {
    console.error = originalError;
  }
});

test("rejects missing request context through the real list service", async () => {
  const handler = createDocumentGovernanceListHandler();
  const res = createResponse();

  await handler(
    {
      organizationId: undefined,
      workspaceId: undefined,
    },
    res
  );

  assert.equal(res.statusCode, 400);
  assert.equal(
    res.body.message,
    "Organisation and workspace context are required."
  );
});

test("decision handler passes authenticated scope and signature evidence to the service", async () => {
  let received;
  const expectedAction = {
    id: "action-1",
    decision: "APPROVE_AND_SIGN",
    signatureImageSizeBytes: 1024n,
  };

  const handler = createDocumentGovernanceDecisionHandler({
    decide: async (args) => {
      received = args;
      return expectedAction;
    },
    prismaClient: { marker: "test-prisma" },
  });

  const req = {
    params: {
      workflowId: "workflow-1",
      stageId: "stage-1",
    },
    user: { id: "user-1" },
    organizationId: "org-1",
    workspaceId: "workspace-1",
    body: {
      decision: "APPROVE_AND_SIGN",
      signerName: "Test Signer",
      signerEmail: "signer@example.com",
      signatureKind: "DRAWN",
      signaturePlacement: '{"pageIndex":0,"x":0.1,"y":0.2,"width":0.2,"height":0.1}',
    },
    file: {
      buffer: Buffer.from("signature-image"),
      mimetype: "image/png",
    },
  };

  const res = createResponse();

  await handler(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.action.signatureImageSizeBytes, "1024");

  assert.equal(received.workflowId, "workflow-1");
  assert.equal(received.stageId, "stage-1");
  assert.equal(received.userId, "user-1");
  assert.equal(received.organizationId, "org-1");
  assert.equal(received.workspaceId, "workspace-1");
  assert.deepEqual(received.signaturePlacement, {
    pageIndex: 0,
    x: 0.1,
    y: 0.2,
    width: 0.2,
    height: 0.1,
  });
  assert.deepEqual(received.signatureBuffer, Buffer.from("signature-image"));
  assert.equal(received.signatureMimeType, "image/png");
  assert.equal(received.prismaClient.marker, "test-prisma");
});

test("decision handler returns service validation errors safely", async () => {
  const handler = createDocumentGovernanceDecisionHandler({
    decide: async () => {
      const error = new Error("The stage is not active.");
      error.statusCode = 409;
      error.code = "STAGE_NOT_ACTIVE";
      throw error;
    },
  });

  const res = createResponse();

  await handler({
    params: { workflowId: "workflow-1", stageId: "stage-1" },
    user: { id: "user-1" },
    organizationId: "org-1",
    workspaceId: "workspace-1",
    body: { decision: "APPROVE_AND_SIGN" },
  }, res);

  assert.equal(res.statusCode, 409);
  assert.deepEqual(res.body, {
    success: false,
    message: "The stage is not active.",
    code: "STAGE_NOT_ACTIVE",
  });
});

test("decision handler rejects malformed signature placement before service execution", async () => {
  let called = false;

  const handler = createDocumentGovernanceDecisionHandler({
    decide: async () => {
      called = true;
    },
  });

  const res = createResponse();

  await handler({
    params: { workflowId: "workflow-1", stageId: "stage-1" },
    user: { id: "user-1" },
    organizationId: "org-1",
    workspaceId: "workspace-1",
    body: { signaturePlacement: "{invalid-json" },
  }, res);

  assert.equal(res.statusCode, 400);
  assert.equal(res.body.success, false);
  assert.equal(called, false);
});

test("decision handler hides unexpected internal errors", async () => {
  const originalError = console.error;
  console.error = () => {};

  try {
    const handler = createDocumentGovernanceDecisionHandler({
      decide: async () => {
        throw new Error("sensitive database connection details");
      },
    });

    const res = createResponse();

    await handler({
      params: { workflowId: "workflow-1", stageId: "stage-1" },
      user: { id: "user-1" },
      organizationId: "org-1",
      workspaceId: "workspace-1",
      body: { decision: "REJECT", reason: "Test rejection" },
    }, res);

    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.body, {
      success: false,
      message: "The document governance decision could not be completed.",
    });
    assert.equal(
      JSON.stringify(res.body).includes("sensitive database"),
      false
    );
  } finally {
    console.error = originalError;
  }
});

// Exercise the real Multer middleware over HTTP without an additional dependency.
async function postSignatureUpload(
  mimeType,
  bytes,
  { fieldName = "signature", extraFiles = [] } = {}
) {
  const app = express();

  app.post(
    "/upload",
    receiveDocumentGovernanceSignature,
    (req, res) => res.status(200).json({
      success: true,
      mimetype: req.file.mimetype,
      size: req.file.size,
    })
  );

  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });

  try {
    const address = server.address();
    const form = new FormData();
    form.append(
      fieldName,
      new Blob([bytes], { type: mimeType }),
      "signature-upload"
    );

    for (const file of extraFiles) {
      form.append(
        file.fieldName || "signature",
        new Blob([file.bytes], { type: file.mimeType }),
        "extra-signature"
      );
    }

    const response = await fetch(
      "http://127.0.0.1:" + address.port + "/upload",
      { method: "POST", body: form }
    );

    return {
      status: response.status,
      body: await response.json(),
    };
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

test("signature upload middleware accepts PNG MIME uploads", async () => {
  const result = await postSignatureUpload(
    "image/png",
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  );

  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.equal(result.body.mimetype, "image/png");
  assert.equal(result.body.size, 8);
});

test("signature upload middleware accepts JPEG MIME uploads", async () => {
  const result = await postSignatureUpload(
    "image/jpeg",
    Buffer.from([255, 216, 255, 217])
  );

  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.equal(result.body.mimetype, "image/jpeg");
  assert.equal(result.body.size, 4);
});

test("signature upload middleware rejects unsupported MIME types", async () => {
  const result = await postSignatureUpload(
    "image/gif",
    Buffer.from("GIF89a")
  );

  assert.equal(result.status, 415);
  assert.equal(result.body.success, false);
  assert.equal(result.body.message, "Signature must be a PNG or JPEG image.");
});

test("signature upload middleware rejects files larger than 2 MB", async () => {
  const result = await postSignatureUpload(
    "image/png",
    Buffer.alloc((2 * 1024 * 1024) + 1, 1)
  );

  assert.equal(result.status, 413);
  assert.equal(result.body.success, false);
  assert.equal(result.body.message, "Signature image must not exceed 2 MB.");
});

// The endpoint accepts exactly one file, under the "signature" field.
test("signature upload middleware rejects unexpected file fields", async () => {
  const result = await postSignatureUpload(
    "image/png",
    Buffer.from([137, 80, 78, 71]),
    { fieldName: "attachment" }
  );

  assert.equal(result.status, 400);
  assert.equal(result.body.success, false);
  assert.equal(result.body.message, "Invalid signature upload.");
});

test("signature upload middleware rejects multiple files", async () => {
  const result = await postSignatureUpload(
    "image/png",
    Buffer.from([137, 80, 78, 71]),
    {
      extraFiles: [{
        mimeType: "image/png",
        bytes: Buffer.from([137, 80, 78, 71]),
      }],
    }
  );

  assert.equal(result.status, 400);
  assert.equal(result.body.success, false);
  assert.equal(result.body.message, "Invalid signature upload.");
});

test("return OTP request handler passes the link token and returns the challenge", async () => {
  let received;

  const handler = createDocumentGovernanceReturnOtpRequestHandler({
    requestOtp: async (args) => {
      received = args;
      return {
        challengeId: "challenge-1",
        expiresAt: new Date("2026-12-08T10:15:00.000Z"),
        verificationMethod: "EMAIL_OTP",
      };
    },
  });

  const res = createResponse();
  await handler({ body: { token: "return-link-token" } }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.challengeId, "challenge-1");
  assert.deepEqual(received, { token: "return-link-token" });
});

test("return OTP verification handler passes token, challenge and code", async () => {
  let received;

  const handler = createDocumentGovernanceReturnOtpVerifyHandler({
    verifyOtp: async (args) => {
      received = args;
      return {
        verified: true,
        downloadToken: "one-time-download-token",
        accessExpiresAt: new Date("2026-12-08T10:15:00.000Z"),
      };
    },
  });

  const res = createResponse();
  await handler({
    body: {
      token: "return-link-token",
      challengeId: "challenge-1",
      otp: "123456",
    },
  }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.downloadToken, "one-time-download-token");
  assert.deepEqual(received, {
    token: "return-link-token",
    challengeId: "challenge-1",
    otp: "123456",
  });
});

test("return OTP handlers preserve controlled service errors", async () => {
  const handler = createDocumentGovernanceReturnOtpVerifyHandler({
    verifyOtp: async () => {
      const error = new Error("The verification code is incorrect.");
      error.statusCode = 401;
      error.code = "OTP_INVALID";
      throw error;
    },
  });

  const res = createResponse();
  await handler({ body: {} }, res);

  assert.equal(res.statusCode, 401);
  assert.deepEqual(res.body, {
    success: false,
    message: "The verification code is incorrect.",
    code: "OTP_INVALID",
  });
});

test("return download streams the PDF and records completion after response finish", async () => {
  const temporaryFolder = await mkdtemp(
    path.join(os.tmpdir(), "document-governance-route-")
  );
  const filePath = path.join(temporaryFolder, "original.pdf");
  const pdfBytes = Buffer.from("%PDF-1.4\nreturn-route-test\n%%EOF");
  await writeFile(filePath, pdfBytes);

  const received = [];
  let cleanupCalled = false;
  let resolveDownloadEvent;
  let resolveCleanup;
  const downloadEventRecorded = new Promise((resolve) => {
    resolveDownloadEvent = resolve;
  });
  const downloadCleanupCompleted = new Promise((resolve) => {
    resolveCleanup = resolve;
  });

  const handler = createDocumentGovernanceReturnDownloadHandler({
    prepareDownload: async (args) => {
      received.push({ downloadToken: args.downloadToken });
      return {
        returnId: "return-1",
        reference: "DG-2026-001",
        filename: "original.pdf",
        filePath,
        sizeBytes: pdfBytes.length,
        cleanup: async () => {
          cleanupCalled = true;
          resolveCleanup();
        },
      };
    },
    recordDownloadEvent: async (args) => {
      received.push({ event: args });
      resolveDownloadEvent();
    },
  });

  const app = express();
  app.use(express.json());
  app.post("/download", handler);
  const server = app.listen(0, "127.0.0.1");

  try {
    await new Promise((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });

    const address = server.address();
    const response = await fetch(
      `http://127.0.0.1:${address.port}/download`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ downloadToken: "download-token-1" }),
      }
    );
    const downloadedBytes = Buffer.from(await response.arrayBuffer());

    await Promise.all([
      downloadEventRecorded,
      downloadCleanupCompleted,
    ]);

    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/pdf");
    assert.equal(
      response.headers.get("cache-control"),
      "private, no-store, no-cache, must-revalidate"
    );
    assert.equal(response.headers.get("pragma"), "no-cache");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.match(
      response.headers.get("content-disposition"),
      /attachment; filename="original\.pdf"/
    );
    assert.equal(
      response.headers.get("content-length"),
      String(pdfBytes.length)
    );
    assert.deepEqual(downloadedBytes, pdfBytes);
    assert.deepEqual(received[0], {
      downloadToken: "download-token-1",
    });
    assert.equal(received[1].event.returnId, "return-1");
    assert.equal(
      received[1].event.eventType,
      "RETURN_DOWNLOAD_COMPLETED"
    );
    assert.equal(cleanupCalled, true);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    await rm(temporaryFolder, { recursive: true, force: true });
  }
});

test("return download handler returns controlled preparation errors", async () => {
  const handler = createDocumentGovernanceReturnDownloadHandler({
    prepareDownload: async () => {
      const error = new Error("Download authorisation has expired.");
      error.statusCode = 410;
      error.code = "DOWNLOAD_AUTHORIZATION_EXPIRED";
      throw error;
    },
  });

  const res = createResponse();
  await handler({ body: { downloadToken: "expired-token" } }, res);

  assert.equal(res.statusCode, 410);
  assert.deepEqual(res.body, {
    success: false,
    message: "Download authorisation has expired.",
    code: "DOWNLOAD_AUTHORIZATION_EXPIRED",
  });
});




test("return download records failure and cleans up when the staged PDF is missing", async () => {
  const temporaryFolder = await mkdtemp(
    path.join(os.tmpdir(), "document-governance-missing-")
  );
  const missingFilePath = path.join(temporaryFolder, "missing.pdf");

  const receivedEvents = [];
  let cleanupCalled = false;
  let resolveDownloadEvent;
  let resolveCleanup;

  const downloadEventRecorded = new Promise((resolve) => {
    resolveDownloadEvent = resolve;
  });
  const downloadCleanupCompleted = new Promise((resolve) => {
    resolveCleanup = resolve;
  });

  const handler = createDocumentGovernanceReturnDownloadHandler({
    prepareDownload: async () => ({
      returnId: "return-missing",
      filename: "missing.pdf",
      filePath: missingFilePath,
      sizeBytes: 100,
      cleanup: async () => {
        cleanupCalled = true;
        resolveCleanup();
      },
    }),
    recordDownloadEvent: async (args) => {
      receivedEvents.push(args);
      resolveDownloadEvent();
    },
  });

  const app = express();
  app.use(express.json());
  app.post("/download", handler);
  const server = app.listen(0, "127.0.0.1");

  try {
    await new Promise((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });

    const address = server.address();
    const response = await fetch(
      `http://127.0.0.1:${address.port}/download`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ downloadToken: "download-token-missing" }),
      }
    );
    const responseBody = await response.json();

    await Promise.all([
      downloadEventRecorded,
      downloadCleanupCompleted,
    ]);

    assert.equal(response.status, 500);
    assert.deepEqual(responseBody, {
      success: false,
      message: "The returned document could not be streamed.",
    });
    assert.equal(
      JSON.stringify(responseBody).includes(missingFilePath),
      false
    );
    assert.equal(receivedEvents.length, 1);
    assert.equal(receivedEvents[0].returnId, "return-missing");
    assert.equal(
      receivedEvents[0].eventType,
      "RETURN_DOWNLOAD_FAILED"
    );
    assert.equal(cleanupCalled, true);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    await rm(temporaryFolder, { recursive: true, force: true });
  }
});

test("return download records failure and cleans up when the client disconnects", async () => {
  const temporaryFolder = await mkdtemp(
    path.join(os.tmpdir(), "document-governance-disconnect-")
  );
  const filePath = path.join(temporaryFolder, "large-return.pdf");
  const fileContents = Buffer.alloc(32 * 1024 * 1024, 0x41);
  fileContents.write("%PDF-1.7\n");
  await writeFile(filePath, fileContents);

  const receivedEvents = [];
  let cleanupCalled = false;
  let resolveDownloadEvent;
  let resolveCleanup;

  const downloadEventRecorded = new Promise((resolve) => {
    resolveDownloadEvent = resolve;
  });
  const downloadCleanupCompleted = new Promise((resolve) => {
    resolveCleanup = resolve;
  });

  const handler = createDocumentGovernanceReturnDownloadHandler({
    prepareDownload: async () => ({
      returnId: "return-disconnected",
      filename: "large-return.pdf",
      filePath,
      sizeBytes: fileContents.length,
      cleanup: async () => {
        cleanupCalled = true;
        resolveCleanup();
      },
    }),
    recordDownloadEvent: async (args) => {
      receivedEvents.push(args);
      resolveDownloadEvent();
    },
  });

  const app = express();
  app.use(express.json());
  app.post("/download", handler);
  const server = app.listen(0, "127.0.0.1");

  try {
    await new Promise((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });

    const address = server.address();
    const controller = new AbortController();

    const response = await fetch(
      `http://127.0.0.1:${address.port}/download`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ downloadToken: "download-token-disconnected" }),
        signal: controller.signal,
      }
    );

    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-length"), String(fileContents.length));

    const reader = response.body.getReader();
    const firstChunk = await reader.read();

    assert.equal(firstChunk.done, false);

    controller.abort();
    await reader.cancel().catch(() => {});

    await Promise.all([
      downloadEventRecorded,
      downloadCleanupCompleted,
    ]);

    assert.equal(receivedEvents.length, 1);
    assert.equal(receivedEvents[0].returnId, "return-disconnected");
    assert.equal(
      receivedEvents[0].eventType,
      "RETURN_DOWNLOAD_FAILED"
    );
    assert.equal(cleanupCalled, true);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    await rm(temporaryFolder, { recursive: true, force: true });
  }
});

test("creates a governance template using the authorised organisation and creator", async () => {
  let received;
  const expected = { id: "template-1", name: "Actor Contract" };

  const handler = createDocumentGovernanceTemplateHandler({
    createTemplate: async (args) => {
      received = args;
      return expected;
    },
  });

  const res = createResponse();

  await handler(
    {
      organizationId: "org-1",
      user: { id: "creator-1" },
      body: {
        name: "Actor Contract",
        description: "Contract approval stages",
        profile: "ACTOR_CONTRACT",
        changeNote: "Initial version",
        stages: [{ stageOrder: 1, name: "Review", approverRoleId: "role-1", approverScope: "ORGANIZATION" }],
      },
    },
    res
  );

  assert.equal(res.statusCode, 201);
  assert.deepEqual(res.body, { success: true, template: expected });
  assert.equal(received.organizationId, "org-1");
  assert.equal(received.createdById, "creator-1");
  assert.equal(received.name, "Actor Contract");
  assert.equal(received.profile, "ACTOR_CONTRACT");
  assert.equal(received.changeNote, "Initial version");
  assert.equal(received.stages[0].approverRoleId, "role-1");
});

test("creates an immutable template version using the route template ID", async () => {
  let received;
  const expected = { id: "version-2", versionNumber: 2 };

  const handler = createDocumentGovernanceTemplateVersionHandler({
    createVersion: async (args) => {
      received = args;
      return expected;
    },
  });

  const res = createResponse();

  await handler(
    {
      organizationId: "org-1",
      user: { id: "creator-2" },
      params: { templateId: "template-1" },
      body: {
        changeNote: "Add legal review",
        stages: [{ stageOrder: 1, name: "Legal Review", approverRoleId: "role-2", approverScope: "ORGANIZATION" }],
      },
    },
    res
  );

  assert.equal(res.statusCode, 201);
  assert.deepEqual(res.body, { success: true, version: expected });
  assert.equal(received.organizationId, "org-1");
  assert.equal(received.templateId, "template-1");
  assert.equal(received.createdById, "creator-2");
  assert.equal(received.changeNote, "Add legal review");
  assert.equal(received.stages[0].approverRoleId, "role-2");
});

test("returns safe template validation errors with their mapped status", async () => {
  const handler = createDocumentGovernanceTemplateHandler({
    createTemplate: async () => {
      throw new DocumentGovernanceTemplateError(
        "INVALID_STAGES",
        "At least one valid approval stage is required."
      );
    },
  });

  const res = createResponse();

  await handler(
    {
      organizationId: "org-1",
      user: { id: "creator-1" },
      body: {},
    },
    res
  );

  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, {
    success: false,
    message: "At least one valid approval stage is required.",
    code: "INVALID_STAGES",
  });
});

test("does not expose unexpected template service errors", async () => {
  const originalError = console.error;
  console.error = () => {};

  try {
    const handler = createDocumentGovernanceTemplateVersionHandler({
      createVersion: async () => {
        throw new Error("database credentials must not be exposed");
      },
    });

    const res = createResponse();

    await handler(
      {
        organizationId: "org-1",
        user: { id: "creator-1" },
        params: { templateId: "template-1" },
        body: {},
      },
      res
    );

    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.body, {
      success: false,
      message: "The document governance template version could not be created.",
    });
    assert.equal(
      JSON.stringify(res.body).includes("database credentials"),
      false
    );
  } finally {
    console.error = originalError;
  }
});

async function createTemporaryGovernancePdf() {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "diraflow-governance-route-test-")
  );
  const filePath = path.join(directory, "source.pdf");
  await writeFile(filePath, "%PDF-1.7 test document");
  return { directory, filePath };
}

test("creates a document governance workflow with authenticated context and Actor case", async () => {
  const temporary = await createTemporaryGovernancePdf();
  let received;
  const expected = { id: "workflow-1", reference: "DG-2026-001" };

  try {
    const handler = createDocumentGovernanceWorkflowHandler({
      createWorkflow: async (args) => {
        received = args;
        return expected;
      },
      prismaClient: { testDatabase: true },
    });
    const res = createResponse();

    await handler(
      {
        organizationId: "org-1",
        workspaceId: "workspace-1",
        user: { id: "creator-1" },
        body: {
          templateVersionId: "template-version-1",
          title: "Actor Appearance Agreement",
          description: "Production agreement",
          sourceModule: "actors",
          sourceRecordType: "Actor",
          sourceRecordId: "actor-1",
          actorId: "actor-1",
          actorCase: JSON.stringify({
            caseType: "CONTRACT",
            notes: "Feature production",
          }),
        },
        file: {
          path: temporary.filePath,
          originalname: "agreement.pdf",
          mimetype: "application/pdf",
          size: 24,
        },
      },
      res
    );

    assert.equal(res.statusCode, 201);
    assert.deepEqual(res.body, { success: true, workflow: expected });
    assert.equal(received.organizationId, "org-1");
    assert.equal(received.workspaceId, "workspace-1");
    assert.equal(received.createdById, "creator-1");
    assert.equal(received.templateVersionId, "template-version-1");
    assert.equal(received.title, "Actor Appearance Agreement");
    assert.equal(received.actorId, "actor-1");
    assert.deepEqual(received.actorCase, {
      caseType: "CONTRACT",
      notes: "Feature production",
    });
    assert.equal(received.document.path, temporary.filePath);
    assert.deepEqual(received.prismaClient, { testDatabase: true });
    await assert.rejects(access(temporary.filePath));
  } finally {
    await rm(temporary.directory, { recursive: true, force: true });
  }
});

test("requires a PDF document to create a governance workflow", async () => {
  let called = false;
  const handler = createDocumentGovernanceWorkflowHandler({
    createWorkflow: async () => {
      called = true;
      return {};
    },
  });
  const res = createResponse();

  await handler(
    {
      organizationId: "org-1",
      workspaceId: "workspace-1",
      user: { id: "creator-1" },
      body: {},
    },
    res
  );

  assert.equal(res.statusCode, 400);
  assert.equal(called, false);
  assert.equal(res.body.success, false);
});

test("rejects malformed Actor case JSON and removes the temporary upload", async () => {
  const temporary = await createTemporaryGovernancePdf();
  let called = false;

  try {
    const handler = createDocumentGovernanceWorkflowHandler({
      createWorkflow: async () => {
        called = true;
        return {};
      },
    });
    const res = createResponse();

    await handler(
      {
        organizationId: "org-1",
        workspaceId: "workspace-1",
        user: { id: "creator-1" },
        body: { actorCase: "{invalid-json" },
        file: {
          path: temporary.filePath,
          originalname: "agreement.pdf",
          mimetype: "application/pdf",
          size: 24,
        },
      },
      res
    );

    assert.equal(res.statusCode, 400);
    assert.equal(res.body.message, "Actor case details must be valid JSON.");
    assert.equal(called, false);
    await assert.rejects(access(temporary.filePath));
  } finally {
    await rm(temporary.directory, { recursive: true, force: true });
  }
});

test("maps controlled workflow errors and removes the temporary upload", async () => {
  const temporary = await createTemporaryGovernancePdf();

  try {
    const handler = createDocumentGovernanceWorkflowHandler({
      createWorkflow: async () => {
        throw new DocumentGovernanceWorkflowError(
          "TEMPLATE_UNAVAILABLE",
          "The selected template is unavailable."
        );
      },
    });
    const res = createResponse();

    await handler(
      {
        organizationId: "org-1",
        workspaceId: "workspace-1",
        user: { id: "creator-1" },
        body: {},
        file: {
          path: temporary.filePath,
          originalname: "agreement.pdf",
          mimetype: "application/pdf",
          size: 24,
        },
      },
      res
    );

    assert.equal(res.statusCode, 404);
    assert.deepEqual(res.body, {
      success: false,
      message: "The selected template is unavailable.",
      code: "TEMPLATE_UNAVAILABLE",
    });
    await assert.rejects(access(temporary.filePath));
  } finally {
    await rm(temporary.directory, { recursive: true, force: true });
  }
});

test("hides unexpected workflow errors and removes the temporary upload", async () => {
  const temporary = await createTemporaryGovernancePdf();
  const originalError = console.error;
  console.error = () => {};

  try {
    const handler = createDocumentGovernanceWorkflowHandler({
      createWorkflow: async () => {
        throw new Error("database credentials must not be exposed");
      },
    });
    const res = createResponse();

    await handler(
      {
        organizationId: "org-1",
        workspaceId: "workspace-1",
        user: { id: "creator-1" },
        body: {},
        file: {
          path: temporary.filePath,
          originalname: "agreement.pdf",
          mimetype: "application/pdf",
          size: 24,
        },
      },
      res
    );

    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.body, {
      success: false,
      message: "The document governance workflow could not be created.",
    });
    assert.equal(
      JSON.stringify(res.body).includes("database credentials"),
      false
    );
    await assert.rejects(access(temporary.filePath));
  } finally {
    console.error = originalError;
    await rm(temporary.directory, { recursive: true, force: true });
  }
});