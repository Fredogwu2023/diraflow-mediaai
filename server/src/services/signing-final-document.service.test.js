import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";

import {
  generateSigningEvidencePdf,
} from "./signing-final-document.service.js";

async function createOriginalPdf() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  page.drawText("Original agreement page");
  return Buffer.from(await pdf.save());
}

function hash(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

async function setup() {
  const originalPdfBuffer = await createOriginalPdf();

  return {
    originalPdfBuffer,
    envelope: {
      reference: "DF-SIGN-TEST-001",
      title: "Test Agreement",
      documentFilename: "agreement.pdf",
      documentSha256: hash(originalPdfBuffer),
    },
    signatureEvents: [
      {
        signerName: "First Signer",
        signedAt: new Date("2026-12-01T10:00:00.000Z"),
        verificationMethod: "EMAIL_OTP",
        signingIntent: "I agree to sign electronically.",
        documentSha256: hash(originalPdfBuffer),
      },
    ],
  };
}

test("appends a certificate while preserving the original PDF page", async () => {
  const input = await setup();

  const output = await generateSigningEvidencePdf(input);
  const resultPdf = await PDFDocument.load(output);

  assert.ok(Buffer.isBuffer(output));
  assert.equal(resultPdf.getPageCount(), 2);
  assert.equal(hash(input.originalPdfBuffer), input.envelope.documentSha256);
  assert.notEqual(hash(output), input.envelope.documentSha256);
});

test("rejects an original PDF whose checksum does not match", async () => {
  const input = await setup();
  input.envelope.documentSha256 = "a".repeat(64);

  await assert.rejects(
    generateSigningEvidencePdf(input),
    /checksum does not match/i
  );
});

test("rejects missing signature evidence", async () => {
  const input = await setup();
  input.signatureEvents = [];

  await assert.rejects(
    generateSigningEvidencePdf(input),
    /No recorded signature evidence/i
  );
});

test("rejects signature evidence for a different document", async () => {
  const input = await setup();
  input.signatureEvents[0].documentSha256 = "b".repeat(64);

  await assert.rejects(
    generateSigningEvidencePdf(input),
    /incomplete or inconsistent/i
  );
});

test("rejects a malformed original PDF", async () => {
  const input = await setup();
  input.originalPdfBuffer = Buffer.from("%PDF-invalid");
  input.envelope.documentSha256 = hash(input.originalPdfBuffer);
  input.signatureEvents[0].documentSha256 = hash(input.originalPdfBuffer);

  await assert.rejects(
    generateSigningEvidencePdf(input),
    /not a readable PDF/i
  );
});
