import assert from "node:assert/strict";
import test from "node:test";
import multer from "multer";
import { mkdtemp, writeFile, access, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  sendUploadError,
  createSigningDocumentPreviewHandler,
  createActorSigningIdentityOtpRequestHandler,
  createActorSigningIdentityOtpVerifyHandler,
  createActorSigningCompletionHandler,
  createListOrganizationSigningAccessHandler,
  createGrantOrganizationSigningAccessHandler,
  createRevokeOrganizationSigningAccessHandler,
} from "./signing.routes.js";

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

test("oversized signing PDF returns HTTP 413", () => {
  const response = createResponse();
  const error = new multer.MulterError("LIMIT_FILE_SIZE");

  sendUploadError(response, error);

  assert.equal(response.statusCode, 413);
  assert.equal(response.body.success, false);
  assert.match(response.body.message, /100 MB/);
});

test("invalid multipart upload returns HTTP 400", () => {
  const response = createResponse();
  const error = new multer.MulterError("LIMIT_UNEXPECTED_FILE");

  sendUploadError(response, error);

  assert.equal(response.statusCode, 400);
  assert.equal(response.body.success, false);
  assert.match(response.body.message, /multipart upload is invalid/i);
});

test("unsupported file type returns HTTP 400", () => {
  const response = createResponse();
  const error = new Error("Only PDF agreement files are supported.");
  error.code = "SIGNING_INVALID_FILE_TYPE";

  sendUploadError(response, error);

  assert.equal(response.statusCode, 400);
  assert.equal(response.body.success, false);
  assert.equal(response.body.message, "Only PDF agreement files are supported.");
});

test("unexpected upload storage error returns HTTP 500", () => {
  const response = createResponse();
  const originalError = console.error;
  console.error = () => {};

  try {
    sendUploadError(response, new Error("Temporary storage unavailable"));
  } finally {
    console.error = originalError;
  }

  assert.equal(response.statusCode, 500);
  assert.equal(response.body.success, false);
  assert.equal(
    response.body.message,
    "The agreement upload could not be processed."
  );
});


test("signing document preview returns a bounded description and cleans up the temporary PDF", async () => {
  const directory = await mkdtemp(join(tmpdir(), "signing-preview-test-"));
  const filePath = join(directory, "agreement.pdf");
  await writeFile(filePath, "temporary PDF test content");

  const handler = createSigningDocumentPreviewHandler({
    extract: async () => ({
      text: "  Service Agreement   between the parties.  ".repeat(30),
    }),
  });

  const response = createResponse();
  await handler({
    file: {
      path: filePath,
      originalname: "agreement.pdf",
      size: 27,
    },
  }, response);

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.success, true);
  assert.equal(response.body.extractionAvailable, true);
  assert.equal(response.body.description.length, 500);
  await assert.rejects(access(filePath));
  await rm(directory, { recursive: true, force: true });
});

test("signing document preview allows scanned PDFs without selectable text", async () => {
  const directory = await mkdtemp(join(tmpdir(), "signing-preview-test-"));
  const filePath = join(directory, "scanned.pdf");
  await writeFile(filePath, "temporary PDF test content");

  const handler = createSigningDocumentPreviewHandler({
    extract: async () => {
      throw new Error("NO_SELECTABLE_PDF_TEXT");
    },
  });

  const response = createResponse();
  await handler({
    file: {
      path: filePath,
      originalname: "scanned.pdf",
      size: 27,
    },
  }, response);

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.success, true);
  assert.equal(response.body.extractionAvailable, false);
  assert.equal(response.body.description, "");
  await assert.rejects(access(filePath));
  await rm(directory, { recursive: true, force: true });
});

test("Actor identity OTP request forwards authenticated organisation and participant scope", async () => {
  let received;
  const handler = createActorSigningIdentityOtpRequestHandler({
    createOtp: async (input) => {
      received = input;
      return { challengeId: "challenge-1", expiresAt: "2026-12-07T22:00:00.000Z" };
    },
  });

  const response = createResponse();

  await handler({
    organizationId: "org-1",
    workspaceId: "workspace-1",
    params: { envelopeId: "envelope-1", participantId: "participant-1" },
    user: { id: "user-1" },
  }, response);

  assert.deepEqual(received, {
    organizationId: "org-1",
    workspaceId: "workspace-1",
    envelopeId: "envelope-1",
    participantId: "participant-1",
    userId: "user-1",
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.success, true);
  assert.equal(response.body.challengeId, "challenge-1");
});

test("Actor identity OTP verification forwards challenge and OTP with authenticated scope", async () => {
  let received;
  const handler = createActorSigningIdentityOtpVerifyHandler({
    verifyOtp: async (input) => {
      received = input;
      return { verified: true };
    },
  });

  const response = createResponse();

  await handler({
    organizationId: "org-2",
    workspaceId: "workspace-2",
    params: { envelopeId: "envelope-2", participantId: "participant-2" },
    user: { id: "user-2" },
    body: { challengeId: "challenge-2", otp: "123456" },
  }, response);

  assert.deepEqual(received, {
    organizationId: "org-2",
    workspaceId: "workspace-2",
    envelopeId: "envelope-2",
    participantId: "participant-2",
    userId: "user-2",
    challengeId: "challenge-2",
    otp: "123456",
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.success, true);
  assert.equal(response.body.verified, true);
});

test("Actor identity OTP handler preserves service validation errors", async () => {
  const handler = createActorSigningIdentityOtpRequestHandler({
    createOtp: async () => {
      const error = new Error("The participant is not eligible.");
      error.statusCode = 409;
      throw error;
    },
  });

  const response = createResponse();

  await handler({
    organizationId: "org-1",
    workspaceId: "workspace-1",
    params: { envelopeId: "envelope-1", participantId: "participant-1" },
    user: { id: "user-1" },
  }, response);

  assert.equal(response.statusCode, 409);
  assert.equal(response.body.success, false);
  assert.equal(response.body.message, "The participant is not eligible.");
});

test("Actor identity OTP handler hides unexpected internal errors", async () => {
  const originalError = console.error;
  console.error = () => {};

  try {
    const handler = createActorSigningIdentityOtpVerifyHandler({
      verifyOtp: async () => {
        throw new Error("database password or internal detail");
      },
    });

    const response = createResponse();

    await handler({
      organizationId: "org-1",
      workspaceId: "workspace-1",
      params: { envelopeId: "envelope-1", participantId: "participant-1" },
      user: { id: "user-1" },
      body: { challengeId: "challenge-1", otp: "123456" },
    }, response);

    assert.equal(response.statusCode, 500);
    assert.equal(response.body.success, false);
    assert.equal(
      response.body.message,
      "The identity verification request could not be processed."
    );
    assert.doesNotMatch(response.body.message, /database password/i);
  } finally {
    console.error = originalError;
  }
});

test("Actor signing completion forwards authenticated identity and explicit confirmation", async () => {
  let received;
  const handler = createActorSigningCompletionHandler({
    completeSigning: async (input) => {
      received = input;
      return { completed: true, envelopeStatus: "SIGNED" };
    },
  });

  const response = createResponse();

  await handler({
    organizationId: "org-3",
    workspaceId: "workspace-3",
    params: { envelopeId: "envelope-3", participantId: "participant-3" },
    user: { id: "authenticated-user-3" },
    body: {
      challengeId: "challenge-3",
      confirmSigning: true,
      userId: "attacker-controlled-user",
    },
    ip: "192.0.2.10",
    get: (header) => header === "user-agent" ? "DiraFlow-Test/1.0" : undefined,
  }, response);

  assert.deepEqual(received, {
    organizationId: "org-3",
    workspaceId: "workspace-3",
    envelopeId: "envelope-3",
    participantId: "participant-3",
    userId: "authenticated-user-3",
    challengeId: "challenge-3",
    confirmSigning: true,
    ipAddress: "192.0.2.10",
    userAgent: "DiraFlow-Test/1.0",
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.success, true);
  assert.equal(response.body.completed, true);
  assert.equal(response.body.envelopeStatus, "SIGNED");
});

test("Actor signing completion forwards a missing confirmation for service rejection", async () => {
  let received;
  const handler = createActorSigningCompletionHandler({
    completeSigning: async (input) => {
      received = input;
      const error = new Error("Explicit signing confirmation is required.");
      error.statusCode = 400;
      throw error;
    },
  });

  const response = createResponse();

  await handler({
    organizationId: "org-4",
    workspaceId: "workspace-4",
    params: { envelopeId: "envelope-4", participantId: "participant-4" },
    user: { id: "authenticated-user-4" },
    body: { challengeId: "challenge-4", confirmSigning: false },
    headers: { "user-agent": "Fallback-Agent/1.0" },
    ip: "198.51.100.20",
  }, response);

  assert.equal(received.confirmSigning, false);
  assert.equal(received.userId, "authenticated-user-4");
  assert.equal(received.userAgent, "Fallback-Agent/1.0");
  assert.equal(response.statusCode, 400);
  assert.equal(response.body.success, false);
  assert.equal(response.body.message, "Explicit signing confirmation is required.");
});

test("Actor signing completion hides unexpected internal errors", async () => {
  const originalError = console.error;
  console.error = () => {};

  try {
    const handler = createActorSigningCompletionHandler({
      completeSigning: async () => {
        throw new Error("database password or internal detail");
      },
    });

    const response = createResponse();

    await handler({
      organizationId: "org-5",
      workspaceId: "workspace-5",
      params: { envelopeId: "envelope-5", participantId: "participant-5" },
      user: { id: "authenticated-user-5" },
      body: { challengeId: "challenge-5", confirmSigning: true },
    }, response);

    assert.equal(response.statusCode, 500);
    assert.equal(response.body.success, false);
    assert.equal(
      response.body.message,
      "The Actor signing task could not be completed."
    );
    assert.doesNotMatch(response.body.message, /database password/i);
  } finally {
    console.error = originalError;
  }
});
test("grant access handler forwards authenticated organisation, actor and target", async () => {
  let received;

  const handler = createGrantOrganizationSigningAccessHandler({
    grant: async (input) => {
      received = input;
      return { granted: true, alreadyGranted: false };
    },
  });

  const response = createResponse();

  await handler({
    organizationId: "org-1",
    user: { id: "admin-1" },
    params: { userId: "member-1" },
    ip: "192.0.2.20",
    get: (header) => header === "user-agent" ? "DiraFlow-Test/1.0" : undefined,
  }, response);

  assert.equal(received.organizationId, "org-1");
  assert.equal(received.actingUserId, "admin-1");
  assert.equal(received.targetUserId, "member-1");
  assert.equal(received.ipAddress, "192.0.2.20");
  assert.equal(received.userAgent, "DiraFlow-Test/1.0");
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.granted, true);
});

test("grant access handler preserves service authorisation errors", async () => {
  const handler = createGrantOrganizationSigningAccessHandler({
    grant: async () => {
      const error = new Error("Only the organisation owner or an Organisation Admin can manage signing access.");
      error.statusCode = 403;
      throw error;
    },
  });

  const response = createResponse();

  await handler({
    organizationId: "org-1",
    user: { id: "ordinary-user" },
    params: { userId: "member-1" },
  }, response);

  assert.equal(response.statusCode, 403);
  assert.equal(response.body.success, false);
  assert.match(response.body.message, /Only the organisation owner/);
});

test("revoke access handler forwards organisation, authenticated actor and target", async () => {
  let received;

  const handler = createRevokeOrganizationSigningAccessHandler({
    revoke: async (input) => {
      received = input;
      return { revoked: true };
    },
  });

  const response = createResponse();

  await handler({
    organizationId: "org-2",
    user: { id: "owner-2" },
    params: { userId: "member-2" },
    headers: { "user-agent": "Fallback-Agent/1.0" },
  }, response);

  assert.equal(received.organizationId, "org-2");
  assert.equal(received.actingUserId, "owner-2");
  assert.equal(received.targetUserId, "member-2");
  assert.equal(received.userAgent, "Fallback-Agent/1.0");
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.revoked, true);
});

test("revoke access handler hides unexpected internal errors", async () => {
  const originalError = console.error;
  console.error = () => {};

  try {
    const handler = createRevokeOrganizationSigningAccessHandler({
      revoke: async () => {
        throw new Error("database password or internal detail");
      },
    });

    const response = createResponse();

    await handler({
      organizationId: "org-1",
      user: { id: "owner-1" },
      params: { userId: "member-1" },
    }, response);

    assert.equal(response.statusCode, 500);
    assert.equal(response.body.success, false);
    assert.equal(
      response.body.message,
      "Signing-history access could not be revoked."
    );
    assert.doesNotMatch(response.body.message, /database password/i);
  } finally {
    console.error = originalError;
  }
});
test("listing handler forwards authenticated organisation and actor", async () => {
  let received;

  const handler = createListOrganizationSigningAccessHandler({
    list: async (args) => {
      received = args;
      return { members: [{ id: "member-1", hasAccess: true }] };
    },
  });

  const response = createResponse();

  await handler({
    organizationId: "org-1",
    user: { id: "admin-1" },
  }, response);

  assert.equal(response.statusCode, 200);
  assert.equal(received.organizationId, "org-1");
  assert.equal(received.actingUserId, "admin-1");
  assert.equal(response.body.members[0].hasAccess, true);
});

test("listing handler preserves service authorisation errors", async () => {
  const handler = createListOrganizationSigningAccessHandler({
    list: async () => {
      const error = new Error("Not authorised.");
      error.statusCode = 403;
      throw error;
    },
  });

  const response = createResponse();

  await handler({
    organizationId: "org-1",
    user: { id: "ordinary-user" },
  }, response);

  assert.equal(response.statusCode, 403);
  assert.equal(response.body.message, "Not authorised.");
});
