import express from "express";
import { createReadStream } from "node:fs";
import { randomBytes } from "node:crypto";
import {
  requestSigningDeliveryAccessOtp,
  verifySigningDeliveryAccessOtp,
} from "../services/signing-delivery-access.service.js";
import {
  createSigningEmailOtp,
  verifySigningEmailOtp,
} from "../services/signing-otp.service.js";
import {
  completePublicSigning,
} from "../services/signing-completion.service.js";
import {
  prepareSigningDeliveryDownload,
  recordSigningDeliveryDownloadEvent,
} from "../services/signing-delivery-download.service.js";

export function createPublicSigningRouter({
  requestOtp = createSigningEmailOtp,
  verifyOtp = verifySigningEmailOtp,
  completeSignature = completePublicSigning,
  requestDeliveryOtp = requestSigningDeliveryAccessOtp,
  verifyDeliveryOtp = verifySigningDeliveryAccessOtp,
  prepareDownload = prepareSigningDeliveryDownload,
  recordDownloadEvent = recordSigningDeliveryDownloadEvent,
} = {}) {
  const router = express.Router();

  router.post("/invitations/otp/request", async (req, res) => {
    const invitationToken = req.body?.invitationToken;

    if (
      typeof invitationToken !== "string" ||
      invitationToken.length < 32 ||
      invitationToken.length > 256
    ) {
      return res.status(400).json({
        success: false,
        message: "A valid signing invitation token is required.",
      });
    }

    try {
      const result = await requestOtp({ invitationToken });

      return res.status(200).json({
        success: true,
        challengeId: result.challengeId,
        expiresAt: result.expiresAt,
        verificationMethod: result.verificationMethod,
        message: result.message,
      });
    } catch (error) {
      const statusCode =
        Number.isInteger(error.statusCode) &&
        ((error.statusCode >= 400 && error.statusCode < 500) ||
          error.statusCode === 502 ||
          error.statusCode === 503)
          ? error.statusCode
          : 500;

      return res.status(statusCode).json({
        success: false,
        message:
          statusCode === 500
            ? "The verification request could not be processed."
            : error.message,
      });
    }
  });

  router.post("/invitations/otp/verify", async (req, res) => {
    const { invitationToken, challengeId, otp } = req.body || {};

    if (
      typeof invitationToken !== "string" ||
      invitationToken.length < 32 ||
      invitationToken.length > 256 ||
      typeof challengeId !== "string" ||
      typeof otp !== "string" ||
      !/^\d{6}$/.test(otp)
    ) {
      return res.status(400).json({
        success: false,
        message: "The invitation token, challenge ID and six-digit code are required.",
      });
    }

    try {
      const result = await verifyOtp({
        invitationToken,
        challengeId,
        otp,
      });

      return res.status(200).json({
        success: true,
        verified: result.verified,
        verificationMethod: result.verificationMethod,
        verifiedAt: result.verifiedAt,
      });
    } catch (error) {
      const statusCode =
        Number.isInteger(error.statusCode) &&
        ((error.statusCode >= 400 && error.statusCode < 500) ||
          error.statusCode === 502 ||
          error.statusCode === 503)
          ? error.statusCode
          : 500;

      return res.status(statusCode).json({
        success: false,
        message:
          statusCode === 500
            ? "The verification request could not be processed."
            : error.message,
      });
    }
  });

  router.post("/invitations/sign", async (req, res) => {
    const {
      invitationToken,
      challengeId,
      confirmSigning,
    } = req.body || {};

    if (
      typeof invitationToken !== "string" ||
      invitationToken.length < 32 ||
      invitationToken.length > 256 ||
      typeof challengeId !== "string" ||
      !/^[0-9a-f-]{36}$/i.test(challengeId) ||
      confirmSigning !== true
    ) {
      return res.status(400).json({
        success: false,
        message:
          "A valid invitation, verified challenge and explicit signing confirmation are required.",
      });
    }

    try {
      const result = await completeSignature({
        invitationToken,
        challengeId,
        confirmSigning,
        ipAddress: req.ip,
        userAgent: req.get("user-agent") || null,
      });

      return res.status(200).json({
        success: true,
        signerTaskStatus: result.signerTaskStatus,
        envelopeStatus: result.envelopeStatus,
        allSignersComplete: result.allSignersComplete,
        nextSignerPending: result.nextSignerPending,
        nextInvitationStatus: result.nextInvitationStatus,
        nextInvitationNeedsAttention: result.nextInvitationNeedsAttention,
        signingIntent: result.signingIntent,
        verificationMethod: result.verificationMethod,
        identityVerificationNotice: result.identityVerificationNotice,
      });
    } catch (error) {
      const statusCode =
        Number.isInteger(error.statusCode) &&
        ((error.statusCode >= 400 && error.statusCode < 500) ||
          error.statusCode === 502 ||
          error.statusCode === 503)
          ? error.statusCode
          : 500;

      return res.status(statusCode).json({
        success: false,
        message:
          statusCode === 500
            ? "The signature could not be completed."
            : error.message,
      });
    }
  });

  // Secure access page for a completed document delivery.
  router.get("/deliveries/:deliveryId/access", (req, res) => {
    const { deliveryId } = req.params;
    const accessToken = req.query?.token;

    if (
      typeof deliveryId !== "string" ||
      deliveryId.length < 1 ||
      deliveryId.length > 128 ||
      typeof accessToken !== "string" ||
      accessToken.length < 32 ||
      accessToken.length > 256
    ) {
      return res.status(400).send("This document access link is invalid or has expired.");
    }

    const nonce = randomBytes(18).toString("base64");

    res.set({
      "Cache-Control": "no-store, no-cache, must-revalidate, private",
      "Pragma": "no-cache",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy":
        "default-src 'none'; " +
        "style-src 'unsafe-inline'; " +
        `script-src 'nonce-${nonce}'; ` +
        "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    });

    return res.type("html").send(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Secure document access</title>
<style>
  body{font-family:Arial,sans-serif;background:#111827;color:#f9fafb;margin:0;padding:24px}
  main{max-width:440px;margin:8vh auto;background:#1f2937;padding:28px;border-radius:14px}
  h1{font-size:1.45rem;margin-top:0}
  p{line-height:1.55;color:#d1d5db}
  input,button{box-sizing:border-box;width:100%;padding:13px;margin-top:12px;border-radius:7px;font-size:1rem}
  input{background:#111827;color:#fff;border:1px solid #6b7280}
  button{border:0;background:#2563eb;color:white;font-weight:600;cursor:pointer}
  button:disabled{opacity:.55;cursor:not-allowed}
  #status{min-height:48px;margin-top:16px}
  a{display:block;margin-top:16px;color:#93c5fd}
</style>
</head>
<body>
<main>
<h1>Secure document access</h1>
<p>Request a verification code sent to the email address that received this document.</p>
<button id="request" type="button">Send verification code</button>
<label for="otp">Six-digit verification code</label>
<input id="otp" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" placeholder="Enter code">
<button id="verify" type="button">Verify and continue</button>
<p id="status" role="status" aria-live="polite"></p>
<a id="download" hidden>Download verified document</a>
</main>
<script nonce="${nonce}">
(() => {
  const parts = location.pathname.split("/").filter(Boolean);
  const deliveryId = parts[parts.length - 2];
  const params = new URLSearchParams(location.search);
  let accessToken = params.get("token");
  let challengeId = null;

  // Remove the original access token from the visible browser address.
  history.replaceState(null, "", location.pathname);

  const status = document.getElementById("status");
  const requestButton = document.getElementById("request");
  const verifyButton = document.getElementById("verify");
  const otpInput = document.getElementById("otp");
  const downloadLink = document.getElementById("download");

  async function post(path, payload) {
    const response = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      cache: "no-store",
      body: JSON.stringify(payload)
    });

    const result = await response.json().catch(() => ({}));

    if (!response.ok || result.success !== true) {
      throw new Error(result.message || "The request could not be completed.");
    }

    return result;
  }

  requestButton.addEventListener("click", async () => {
    requestButton.disabled = true;
    status.textContent = "Requesting verification code…";

    try {
      const result = await post(
        "/api/signing/public/deliveries/" + encodeURIComponent(deliveryId) + "/otp/request",
        { accessToken }
      );

      challengeId = result.challengeId;
      status.textContent = result.message || "A verification code has been sent.";
      otpInput.focus();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      requestButton.disabled = false;
    }
  });

  verifyButton.addEventListener("click", async () => {
    const otp = otpInput.value.trim();

    if (!challengeId) {
      status.textContent = "Request a verification code first.";
      return;
    }

    if (!/^[0-9]{6}$/.test(otp)) {
      status.textContent = "Enter the six-digit verification code.";
      return;
    }

    verifyButton.disabled = true;
    status.textContent = "Verifying code…";

    try {
      const result = await post(
        "/api/signing/public/deliveries/" + encodeURIComponent(deliveryId) + "/otp/verify",
        { accessToken, challengeId, otp }
      );

      accessToken = null;
      challengeId = null;
      otpInput.value = "";

      downloadLink.href =
        "/api/signing/public/deliveries/" +
        encodeURIComponent(deliveryId) +
        "/download?token=" +
        encodeURIComponent(result.downloadToken);

      downloadLink.hidden = false;
      status.textContent = "Verification successful. Your secure download is authorised for 15 minutes.";
      requestButton.disabled = true;
      verifyButton.hidden = true;
    } catch (error) {
      status.textContent = error.message;
    } finally {
      verifyButton.disabled = false;
    }
  });
})();
</script>
</body>
</html>`);
  });

  // Request a recipient-bound email OTP.
  router.post("/deliveries/:deliveryId/otp/request", async (req, res) => {
    const { deliveryId } = req.params;
    const { accessToken } = req.body || {};

    if (
      typeof deliveryId !== "string" ||
      deliveryId.length < 1 ||
      deliveryId.length > 128 ||
      typeof accessToken !== "string" ||
      accessToken.length < 32 ||
      accessToken.length > 256
    ) {
      return res.status(400).json({
        success: false,
        message: "A valid document access link is required.",
      });
    }

    try {
      const result = await requestDeliveryOtp({
        deliveryId,
        accessToken,
        ipAddress: req.ip,
        userAgent: req.get("user-agent") || null,
      });

      res.set("Cache-Control", "no-store");

      return res.status(200).json({
        success: true,
        challengeId: result.challengeId,
        expiresAt: result.expiresAt,
        message: result.message,
      });
    } catch (error) {
      const statusCode =
        Number.isInteger(error.statusCode) &&
        ((error.statusCode >= 400 && error.statusCode < 500) ||
          error.statusCode === 502 ||
          error.statusCode === 503)
          ? error.statusCode
          : 500;

      return res.status(statusCode).json({
        success: false,
        message:
          statusCode === 500
            ? "The verification request could not be processed."
            : error.message,
      });
    }
  });

  // Verify the recipient OTP and issue a separate download authorisation.
  router.post("/deliveries/:deliveryId/otp/verify", async (req, res) => {
    const { deliveryId } = req.params;
    const { accessToken, challengeId, otp } = req.body || {};

    if (
      typeof deliveryId !== "string" ||
      deliveryId.length < 1 ||
      deliveryId.length > 128 ||
      typeof accessToken !== "string" ||
      accessToken.length < 32 ||
      accessToken.length > 256 ||
      typeof challengeId !== "string" ||
      !/^[0-9a-f-]{36}$/i.test(challengeId) ||
      typeof otp !== "string" ||
      !/^\d{6}$/.test(otp)
    ) {
      return res.status(400).json({
        success: false,
        message: "A valid access link, challenge ID and six-digit code are required.",
      });
    }

    try {
      const result = await verifyDeliveryOtp({
        deliveryId,
        accessToken,
        challengeId,
        otp,
        ipAddress: req.ip,
        userAgent: req.get("user-agent") || null,
      });

      res.set("Cache-Control", "no-store");

      return res.status(200).json({
        success: true,
        verified: result.verified,
        downloadToken: result.downloadToken,
        accessExpiresAt: result.accessExpiresAt,
      });
    } catch (error) {
      const statusCode =
        Number.isInteger(error.statusCode) &&
        ((error.statusCode >= 400 && error.statusCode < 500) ||
          error.statusCode === 502 ||
          error.statusCode === 503)
          ? error.statusCode
          : 500;

      return res.status(statusCode).json({
        success: false,
        message:
          statusCode === 500
            ? "The verification request could not be processed."
            : error.message,
      });
    }
  });
  // Stream a final agreement after recipient OTP verification.
  router.get("/deliveries/:deliveryId/download", async (req, res) => {
    const { deliveryId } = req.params;
    const downloadToken = req.query?.token;

    if (
      typeof deliveryId !== "string" ||
      deliveryId.length < 1 ||
      deliveryId.length > 128 ||
      typeof downloadToken !== "string" ||
      downloadToken.length < 32 ||
      downloadToken.length > 256
    ) {
      return res.status(400).json({
        success: false,
        message: "A valid document download authorisation is required.",
      });
    }

    let prepared;

    try {
      prepared = await prepareDownload({
        deliveryId,
        downloadToken,
        ipAddress: req.ip,
        userAgent: req.get("user-agent") || null,
      });
    } catch (error) {
      const statusCode =
        Number.isInteger(error.statusCode) &&
        error.statusCode >= 400 &&
        error.statusCode < 600
          ? error.statusCode
          : 500;

      return res.status(statusCode).json({
        success: false,
        message:
          statusCode >= 500
            ? "The document could not be prepared for download."
            : error.message,
      });
    }

    let cleaned = false;
    let terminalEventRecorded = false;

    const cleanup = async () => {
      if (cleaned) return;
      cleaned = true;
      await prepared.cleanup?.().catch(() => {});
    };

    const recordTerminalEvent = async (eventType) => {
      if (terminalEventRecorded) return;
      terminalEventRecorded = true;

      await recordDownloadEvent({
        deliveryId,
        eventType,
        ipAddress: req.ip,
        userAgent: req.get("user-agent") || null,
      }).catch(() => {});
    };

    const safeReference = String(prepared.reference || "signed-agreement")
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "signed-agreement";

    res.set({
      "Content-Type": "application/pdf",
      "Content-Length": String(prepared.sizeBytes),
      "Content-Disposition": `attachment; filename="${safeReference}.pdf"`,
      "Cache-Control": "no-store, no-cache, must-revalidate, private",
      "Pragma": "no-cache",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    });

    res.on("finish", () => {
      void recordTerminalEvent("DOWNLOAD_COMPLETED");
      void cleanup();
    });

    res.on("close", () => {
      if (!res.writableFinished) {
        void recordTerminalEvent("DOWNLOAD_FAILED");
        void cleanup();
      }
    });

    const stream = createReadStream(prepared.filePath);

    stream.on("error", () => {
      void recordTerminalEvent("DOWNLOAD_FAILED");
      void cleanup();

      if (!res.headersSent) {
        return res.status(500).json({
          success: false,
          message: "The document download was interrupted.",
        });
      }

      res.destroy();
    });

    stream.pipe(res);
  });
  return router;
}

export default createPublicSigningRouter();


