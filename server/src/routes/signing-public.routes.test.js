import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPublicSigningRouter } from "./signing-public.routes.js";

async function withServer(router, run) {
  const app = express();
  app.use(express.json());
  app.use("/api/signing/public", router);

  const server = createServer(app);

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}/api/signing/public`;

  try {
    await run(baseUrl);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

const validToken = "test-invitation-token-0123456789-abcdef";

test("requests an OTP through the public invitation route", async () => {
  let received;

  const router = createPublicSigningRouter({
    requestOtp: async (input) => {
      received = input;
      return {
        challengeId: "challenge-123",
        expiresAt: "2026-12-03T18:30:00.000Z",
        verificationMethod: "EMAIL_OTP",
        message: "A verification code has been sent.",
      };
    },
  });

  await withServer(router, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/invitations/otp/request`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ invitationToken: validToken }),
      }
    );

    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.success, true);
    assert.equal(body.challengeId, "challenge-123");
    assert.equal(body.verificationMethod, "EMAIL_OTP");
    assert.equal(received.invitationToken, validToken);
    assert.equal(Object.hasOwn(body, "otp"), false);
    assert.equal(Object.hasOwn(body, "participantId"), false);
  });
});

test("rejects an invalid invitation token before calling the OTP service", async () => {
  let called = false;

  const router = createPublicSigningRouter({
    requestOtp: async () => {
      called = true;
      throw new Error("Should not be called");
    },
  });

  await withServer(router, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/invitations/otp/request`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ invitationToken: "short" }),
      }
    );

    const body = await response.json();

    assert.equal(response.status, 400);
    assert.equal(body.success, false);
    assert.equal(called, false);
  });
});

test("verifies an OTP without exposing internal participant or envelope IDs", async () => {
  let received;

  const router = createPublicSigningRouter({
    verifyOtp: async (input) => {
      received = input;
      return {
        verified: true,
        participantId: "internal-participant-id",
        envelopeId: "internal-envelope-id",
        verificationMethod: "EMAIL_OTP",
        verifiedAt: "2026-12-03T18:15:00.000Z",
      };
    },
  });

  await withServer(router, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/invitations/otp/verify`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          invitationToken: validToken,
          challengeId: "challenge-123",
          otp: "123456",
        }),
      }
    );

    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.success, true);
    assert.equal(body.verified, true);
    assert.equal(body.verificationMethod, "EMAIL_OTP");
    assert.equal(received.otp, "123456");
    assert.equal(Object.hasOwn(body, "participantId"), false);
    assert.equal(Object.hasOwn(body, "envelopeId"), false);
  });
});

test("returns the OTP service rate-limit status", async () => {
  const router = createPublicSigningRouter({
    requestOtp: async () => {
      const error = new Error("Too many verification code requests. Try again later.");
      error.statusCode = 429;
      throw error;
    },
  });

  await withServer(router, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/invitations/otp/request`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ invitationToken: validToken }),
      }
    );

    const body = await response.json();

    assert.equal(response.status, 429);
    assert.equal(body.success, false);
  });
});

test("rejects malformed OTP input before calling verification service", async () => {
  let called = false;

  const router = createPublicSigningRouter({
    verifyOtp: async () => {
      called = true;
      return { verified: true };
    },
  });

  await withServer(router, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/invitations/otp/verify`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          invitationToken: validToken,
          challengeId: "challenge-123",
          otp: "12AB",
        }),
      }
    );

    assert.equal(response.status, 400);
    assert.equal(called, false);
  });
});
test("completes signing with explicit confirmation and returns only safe fields", async () => {
  let received;

  const router = createPublicSigningRouter({
    completeSignature: async (input) => {
      received = input;
      return {
        signatureEventId: "internal-signature-event",
        signerTaskStatus: "CLOSED",
        envelopeStatus: "SIGNED",
        allSignersComplete: true,
        nextSignerPending: false,
        nextInvitationStatus: "NOT_REQUIRED",
        nextInvitationNeedsAttention: false,
        signingIntent: "I confirm that I have read and agree to sign this document electronically.",
        verificationMethod: "EMAIL_OTP",
        identityVerificationNotice: "Email verification confirms control of the invited email address.",
      };
    },
  });

  await withServer(router, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/invitations/sign`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "DiraFlow-signing-route-test",
      },
      body: JSON.stringify({
        invitationToken: validToken,
        challengeId: "123e4567-e89b-42d3-a456-426614174000",
        confirmSigning: true,
      }),
    });

    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.success, true);
    assert.equal(body.signerTaskStatus, "CLOSED");
    assert.equal(body.envelopeStatus, "SIGNED");
    assert.equal(body.allSignersComplete, true);
    assert.equal(body.nextInvitationStatus, "NOT_REQUIRED");
    assert.equal(body.nextInvitationNeedsAttention, false);
    assert.equal(received.invitationToken, validToken);
    assert.equal(received.confirmSigning, true);
    assert.equal(received.userAgent, "DiraFlow-signing-route-test");
    assert.equal(Object.hasOwn(body, "signatureEventId"), false);
    assert.equal(Object.hasOwn(body, "participantId"), false);
    assert.equal(Object.hasOwn(body, "envelopeId"), false);
  });
});

test("rejects signature completion without explicit confirmation", async () => {
  let called = false;

  const router = createPublicSigningRouter({
    completeSignature: async () => {
      called = true;
      return {};
    },
  });

  await withServer(router, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/invitations/sign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        invitationToken: validToken,
        challengeId: "123e4567-e89b-42d3-a456-426614174000",
        confirmSigning: false,
      }),
    });

    assert.equal(response.status, 400);
    assert.equal(called, false);
  });
});

test("propagates signing conflict responses without exposing internal details", async () => {
  const router = createPublicSigningRouter({
    completeSignature: async () => {
      const error = new Error("The previous signatory must complete signing first.");
      error.statusCode = 409;
      throw error;
    },
  });

  await withServer(router, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/invitations/sign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        invitationToken: validToken,
        challengeId: "123e4567-e89b-42d3-a456-426614174000",
        confirmSigning: true,
      }),
    });

    const body = await response.json();

    assert.equal(response.status, 409);
    assert.equal(body.success, false);
    assert.match(body.message, /previous signatory/);
    assert.equal(Object.hasOwn(body, "stack"), false);
  });
});

// Secure completed-document delivery access tests.

test("serves the secure delivery access page with protective headers", async () => {
  const router = createPublicSigningRouter();

  await withServer(router, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/deliveries/delivery-123/access?token=${validToken}`
    );

    const html = await response.text();

    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /text\/html/);
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.match(
      response.headers.get("content-security-policy"),
      /script-src 'nonce-/
    );
    assert.match(html, /Secure document access/);
    assert.match(html, /autocomplete="one-time-code"/);
    assert.equal(html.includes(validToken), false);
  });
});

test("requests a delivery OTP without exposing recipient details", async () => {
  let received;

  const router = createPublicSigningRouter({
    requestDeliveryOtp: async (input) => {
      received = input;
      return {
        challengeId: "delivery-challenge-123",
        expiresAt: "2026-12-07T15:15:00.000Z",
        message: "A verification code has been sent.",
        recipientEmail: "private@example.com",
      };
    },
  });

  await withServer(router, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/deliveries/delivery-123/otp/request`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accessToken: validToken }),
      }
    );

    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.success, true);
    assert.equal(body.challengeId, "delivery-challenge-123");
    assert.equal(received.deliveryId, "delivery-123");
    assert.equal(received.accessToken, validToken);
    assert.equal(Object.hasOwn(body, "recipientEmail"), false);
    assert.equal(Object.hasOwn(body, "organizationId"), false);
    assert.equal(Object.hasOwn(body, "downloadToken"), false);
    assert.match(response.headers.get("cache-control"), /no-store/);
  });
});

test("verifies a delivery OTP and returns a separate download token", async () => {
  let received;

  const router = createPublicSigningRouter({
    verifyDeliveryOtp: async (input) => {
      received = input;
      return {
        verified: true,
        downloadToken: "separate-one-time-download-token",
        accessExpiresAt: "2026-12-07T15:30:00.000Z",
      };
    },
  });

  await withServer(router, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/deliveries/delivery-123/otp/verify`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          accessToken: validToken,
          challengeId: "123e4567-e89b-42d3-a456-426614174000",
          otp: "123456",
        }),
      }
    );

    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.success, true);
    assert.equal(body.verified, true);
    assert.equal(body.downloadToken, "separate-one-time-download-token");
    assert.equal(received.deliveryId, "delivery-123");
    assert.equal(received.accessToken, validToken);
    assert.equal(received.otp, "123456");
    assert.equal(Object.hasOwn(body, "recipientEmail"), false);
    assert.equal(Object.hasOwn(body, "participantId"), false);
    assert.match(response.headers.get("cache-control"), /no-store/);
  });
});

test("rejects malformed delivery OTP requests before calling the service", async () => {
  let requestCalled = false;
  let verifyCalled = false;

  const router = createPublicSigningRouter({
    requestDeliveryOtp: async () => {
      requestCalled = true;
      return {};
    },
    verifyDeliveryOtp: async () => {
      verifyCalled = true;
      return {};
    },
  });

  await withServer(router, async (baseUrl) => {
    const requestResponse = await fetch(
      `${baseUrl}/deliveries/delivery-123/otp/request`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accessToken: "short" }),
      }
    );

    const verifyResponse = await fetch(
      `${baseUrl}/deliveries/delivery-123/otp/verify`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          accessToken: validToken,
          challengeId: "not-a-uuid",
          otp: "12AB",
        }),
      }
    );

    assert.equal(requestResponse.status, 400);
    assert.equal(verifyResponse.status, 400);
    assert.equal(requestCalled, false);
    assert.equal(verifyCalled, false);
  });
});

test("propagates delivery OTP rate limits", async () => {
  const router = createPublicSigningRouter({
    requestDeliveryOtp: async () => {
      const error = new Error("Too many verification code requests. Try again later.");
      error.statusCode = 429;
      throw error;
    },
  });

  await withServer(router, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/deliveries/delivery-123/otp/request`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accessToken: validToken }),
      }
    );

    const body = await response.json();

    assert.equal(response.status, 429);
    assert.equal(body.success, false);
    assert.match(body.message, /Too many/);
  });
});

test("streams a verified final PDF only after download authorisation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "diraflow-delivery-route-"));
  const filePath = join(directory, "final.pdf");
  const pdf = Buffer.from("%PDF-1.7`nDiraFlow test agreement`n%%EOF", "utf8");
  await writeFile(filePath, pdf);

  let received;
  let cleanupCalled = false;
  const recordedEvents = [];

  const router = createPublicSigningRouter({
    prepareDownload: async (input) => {
      received = input;
      return {
        filePath,
        sizeBytes: pdf.length,
        reference: "AGREEMENT-2026-001",
        cleanup: async () => {
          cleanupCalled = true;
          await rm(directory, { recursive: true, force: true });
        },
      };
    },
    recordDownloadEvent: async (input) => {
      recordedEvents.push(input);
    },
  });

  try {
    await withServer(router, async (baseUrl) => {
      const response = await fetch(
        `${baseUrl}/deliveries/delivery-123/download?token=${validToken}`
      );
      const body = Buffer.from(await response.arrayBuffer());

      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "application/pdf");
      assert.equal(response.headers.get("content-length"), String(pdf.length));
      assert.match(
        response.headers.get("content-disposition"),
        /attachment; filename="AGREEMENT-2026-001\.pdf"/
      );
      assert.match(response.headers.get("cache-control"), /no-store/);
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
      assert.deepEqual(body, pdf);

      assert.equal(received.deliveryId, "delivery-123");
      assert.equal(received.downloadToken, validToken);
    });

    await new Promise((resolve) => setTimeout(resolve, 30));

    assert.equal(cleanupCalled, true);
    assert.ok(
      recordedEvents.some((event) => event.eventType === "DOWNLOAD_COMPLETED")
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("rejects malformed download authorisation before preparing the PDF", async () => {
  let called = false;

  const router = createPublicSigningRouter({
    prepareDownload: async () => {
      called = true;
      throw new Error("Should not be called");
    },
  });

  await withServer(router, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/deliveries/delivery-123/download?token=short`
    );
    const body = await response.json();

    assert.equal(response.status, 400);
    assert.equal(body.success, false);
    assert.equal(called, false);
  });
});

test("returns a safe error when download authorisation has expired or was consumed", async () => {
  const router = createPublicSigningRouter({
    prepareDownload: async () => {
      const error = new Error("This document download authorisation is invalid or has expired.");
      error.statusCode = 401;
      throw error;
    },
  });

  await withServer(router, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/deliveries/delivery-123/download?token=${validToken}`
    );
    const body = await response.json();

    assert.equal(response.status, 401);
    assert.equal(body.success, false);
    assert.match(body.message, /invalid or has expired/i);
  });
});
