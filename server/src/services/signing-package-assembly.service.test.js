import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PDFDocument } from "pdf-lib";

import {
  generateSigningEvidenceCertificateFile,
  mergeSigningPackagePdfs,
} from "./signing-package-assembly.service.js";

function hash(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

async function createPdf(label) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  page.drawText(label);
  return Buffer.from(await pdf.save());
}

function qpdfExecutable() {
  if (process.env.QPDF_PATH) return process.env.QPDF_PATH;

  if (process.platform === "win32") {
    const installed = "C:\\Program Files\\qpdf\\bin\\qpdf.exe";
    if (existsSync(installed)) return installed;
  }

  return "qpdf";
}

test("creates a certificate containing every document and its signer links", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "diraflow-certificate-test-"));

  try {
    const outputPath = path.join(directory, "certificate.pdf");
    const documents = [
      {
        filename: "01-agreement.pdf",
        sha256: "a".repeat(64),
        sortOrder: 0,
      },
      {
        filename: "02-schedule.pdf",
        sha256: "b".repeat(64),
        sortOrder: 1,
      },
    ];

    const result = await generateSigningEvidenceCertificateFile({
      outputPath,
      envelope: {
        reference: "DF-PACKAGE-001",
        title: "Package Test Agreement",
        packageSha256: "c".repeat(64),
      },
      documents,
      signatureEvents: [
        {
          signerName: "Test Signer",
          signedAt: new Date("2026-12-07T10:00:00.000Z"),
          verificationMethod: "EMAIL_OTP",
          signingIntent: "I agree to sign electronically.",
          evidenceMetadata: {
            documents: documents.map((document) => ({
              filename: document.filename,
              sortOrder: document.sortOrder,
              sha256: document.sha256,
            })),
          },
        },
      ],
      now: new Date("2026-12-07T11:00:00.000Z"),
    });

    const bytes = await readFile(outputPath);
    const certificate = await PDFDocument.load(bytes);

    assert.ok(bytes.length > 0);
    assert.equal(result.sha256, hash(bytes));
    assert.equal(result.sizeBytes, bytes.length);
    assert.equal(certificate.getPageCount(), 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("merges original PDFs in order and appends the evidence certificate", {
  skip: !existsSync(qpdfExecutable()),
}, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "diraflow-qpdf-assembly-test-"));

  try {
    const firstPath = path.join(directory, "01-first.pdf");
    const secondPath = path.join(directory, "02-second.pdf");
    const certificatePath = path.join(directory, "certificate.pdf");
    const outputPath = path.join(directory, "final-package.pdf");

    await Promise.all([
      createPdf("FIRST ORIGINAL DOCUMENT").then((buffer) => import("node:fs/promises").then(({ writeFile }) => writeFile(firstPath, buffer))),
      createPdf("SECOND ORIGINAL DOCUMENT").then((buffer) => import("node:fs/promises").then(({ writeFile }) => writeFile(secondPath, buffer))),
      createPdf("SIGNATURE EVIDENCE CERTIFICATE").then((buffer) => import("node:fs/promises").then(({ writeFile }) => writeFile(certificatePath, buffer))),
    ]);

    await mergeSigningPackagePdfs({
      documentPaths: [firstPath, secondPath],
      certificatePath,
      outputPath,
      qpdfPath: qpdfExecutable(),
    });

    const output = await readFile(outputPath);
    const merged = await PDFDocument.load(output);

    assert.equal(merged.getPageCount(), 3);
    assert.ok(output.subarray(0, 5).equals(Buffer.from("%PDF-")));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("rejects an empty or oversized package path list", async () => {
  await assert.rejects(
    mergeSigningPackagePdfs({
      documentPaths: [],
      certificatePath: "certificate.pdf",
      outputPath: "final.pdf",
    }),
    /Between 1 and 10/
  );

  await assert.rejects(
    mergeSigningPackagePdfs({
      documentPaths: Array.from({ length: 11 }, (_, index) => `${index}.pdf`),
      certificatePath: "certificate.pdf",
      outputPath: "final.pdf",
    }),
    /Between 1 and 10/
  );
});
