import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import {
  PDFDocument,
  StandardFonts,
  rgb,
} from "pdf-lib";

function serviceError(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

function validHash(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/i.test(value);
}

function safeText(value) {
  return String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[^\x20-\x7E]/g, "?")
    .trim();
}

function wrapText(value, font, size, maxWidth) {
  const words = safeText(value).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";

  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;

    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
      line = candidate;
    } else {
      if (line) lines.push(line);
      line = word;
    }
  }

  if (line) lines.push(line);
  return lines.length ? lines : [""];
}

export async function generateSigningEvidenceCertificateFile({
  outputPath,
  envelope,
  documents,
  signatureEvents,
  now = new Date(),
}) {
  if (!outputPath || typeof outputPath !== "string") {
    throw serviceError("A certificate output path is required.");
  }

  if (
    !envelope ||
    typeof envelope.reference !== "string" ||
    typeof envelope.title !== "string"
  ) {
    throw serviceError("The agreement metadata is incomplete.");
  }

  if (
    !Array.isArray(documents) ||
    documents.length < 1 ||
    documents.length > 10
  ) {
    throw serviceError("The signing package must contain between 1 and 10 documents.");
  }

  if (!Array.isArray(signatureEvents) || signatureEvents.length < 1) {
    throw serviceError("No recorded signature evidence is available.");
  }

  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw serviceError("The certificate generation date is invalid.");
  }

  const orderedDocuments = [...documents].sort(
    (a, b) => a.sortOrder - b.sortOrder
  );

  for (let index = 0; index < orderedDocuments.length; index += 1) {
    const document = orderedDocuments[index];

    if (
      document.sortOrder !== index ||
      typeof document.filename !== "string" ||
      !document.filename.trim() ||
      !validHash(document.sha256)
    ) {
      throw serviceError("A package document record is incomplete or out of order.");
    }
  }

  const orderedEvents = [...signatureEvents].sort(
    (a, b) => new Date(a.signedAt) - new Date(b.signedAt)
  );

  for (const event of orderedEvents) {
    if (
      typeof event.signerName !== "string" ||
      !event.signerName.trim() ||
      !event.signedAt ||
      Number.isNaN(new Date(event.signedAt).getTime()) ||
      typeof event.verificationMethod !== "string" ||
      typeof event.signingIntent !== "string"
    ) {
      throw serviceError("A signature evidence record is incomplete.");
    }

    const linkedDocuments = event.evidenceMetadata?.documents;

    if (Array.isArray(linkedDocuments)) {
      for (const link of linkedDocuments) {
        if (!validHash(link.sha256)) {
          throw serviceError("A signer-to-document evidence link is invalid.");
        }
      }
    } else if (!validHash(event.documentSha256)) {
      throw serviceError("A legacy signature document checksum is invalid.");
    }
  }

  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const boldFont = await pdf.embedFont(StandardFonts.HelveticaBold);

  pdf.setTitle(`${envelope.title} - Signature Evidence Certificate`);
  pdf.setSubject(`Electronic signing evidence for ${envelope.reference}`);
  pdf.setKeywords(["DiraFlow", "signing evidence", envelope.reference]);

  const width = 595.28;
  const height = 841.89;
  const margin = 48;
  const maxWidth = width - margin * 2;
  const fontSize = 9;
  const lineHeight = 13;
  const ink = rgb(0.12, 0.15, 0.20);
  const muted = rgb(0.35, 0.39, 0.45);

  let page;
  let y;

  function newPage() {
    page = pdf.addPage([width, height]);
    y = height - margin;

    page.drawText("SIGNATURE EVIDENCE CERTIFICATE", {
      x: margin,
      y,
      size: 15,
      font: boldFont,
      color: ink,
    });

    y -= 25;

    page.drawText("DiraFlow electronic signing record", {
      x: margin,
      y,
      size: 9,
      font,
      color: muted,
    });

    y -= 25;
    page.drawLine({
      start: { x: margin, y },
      end: { x: width - margin, y },
      thickness: 1,
      color: muted,
    });
    y -= 22;
  }

  function drawField(label, value, bold = false) {
    if (y < margin + 55) newPage();

    page.drawText(safeText(label), {
      x: margin,
      y,
      size: fontSize,
      font: bold ? boldFont : font,
      color: ink,
    });
    y -= lineHeight;

    for (const line of wrapText(value, font, fontSize, maxWidth)) {
      if (y < margin + 35) newPage();

      page.drawText(line, {
        x: margin,
        y,
        size: fontSize,
        font,
        color: ink,
      });
      y -= lineHeight;
    }

    y -= 5;
  }

  newPage();

  drawField("Agreement reference", envelope.reference, true);
  drawField("Agreement title", envelope.title);
  drawField("Certificate generated (UTC)", now.toISOString());
  drawField("Package document count", String(orderedDocuments.length));

  if (validHash(envelope.packageSha256)) {
    drawField("Package SHA-256", envelope.packageSha256);
  }

  y -= 5;
  drawField("DOCUMENTS IN SIGNING PACKAGE", "", true);

  for (const document of orderedDocuments) {
    drawField(
      `Document ${document.sortOrder + 1}`,
      document.filename,
      true
    );
    drawField("Document SHA-256", document.sha256);
  }

  y -= 5;
  drawField("RECORDED SIGNATURES", `${orderedEvents.length} signature record(s)`, true);

  for (let index = 0; index < orderedEvents.length; index += 1) {
    const event = orderedEvents[index];
    const links = Array.isArray(event.evidenceMetadata?.documents)
      ? event.evidenceMetadata.documents
      : [{
          filename: orderedDocuments.find(
            (document) => document.sha256.toLowerCase() ===
              String(event.documentSha256 ?? "").toLowerCase()
          )?.filename ?? "Legacy document",
          sha256: event.documentSha256,
        }];

    if (y < margin + 120) newPage();

    drawField(`SIGNER ${index + 1}`, event.signerName, true);
    drawField("Signed at (UTC)", new Date(event.signedAt).toISOString());
    drawField("Verification method", event.verificationMethod);
    drawField("Signing intent", event.signingIntent);

    for (const link of links) {
      drawField(
        "Authorised signature linked to document",
        `${link.filename ?? "Document"} | SHA-256: ${link.sha256}`
      );
    }

    y -= 8;
  }

  if (y < margin + 70) newPage();

  page.drawLine({
    start: { x: margin, y },
    end: { x: width - margin, y },
    thickness: 1,
    color: muted,
  });
  y -= 18;

  const notice = [
    "This certificate records the electronic signing events and the",
    "document checksums associated with this signing package.",
    "It is an evidence record, not a cryptographic PDF digital signature",
    "or independent government identity verification.",
  ];

  for (const line of notice) {
    if (y < margin + 15) newPage();

    page.drawText(line, {
      x: margin,
      y,
      size: 8,
      font,
      color: muted,
    });
    y -= 11;
  }

  const output = Buffer.from(await pdf.save());
  await writeFile(outputPath, output);

  return {
    outputPath,
    sizeBytes: output.length,
    sha256: createHash("sha256").update(output).digest("hex"),
  };
}

async function runQpdf(qpdfPath, args) {
  return await new Promise((resolve, reject) => {
    const child = spawn(qpdfPath, args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve(result);
    };

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");

    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.length > 12000) stdout = stdout.slice(-12000);
    });

    child.stderr.on("data", (chunk) => {
      stderr += chunk;
      if (stderr.length > 12000) stderr = stderr.slice(-12000);
    });

    child.once("error", (error) => {
      finish(new Error(
        `Unable to start qpdf. Configure QPDF_PATH for this runtime. ${error.message}`,
        { cause: error }
      ));
    });

    child.once("close", (code) => {
      if (code === 0) {
        finish(null, { stdout: stdout.trim(), stderr: stderr.trim() });
      } else {
        finish(new Error(
          `qpdf command failed with exit code ${code}: ${stderr.trim()}`
        ));
      }
    });
  });
}

async function readPdfPageCount(qpdfPath, pdfPath) {
  const result = await runQpdf(qpdfPath, [
    "--show-npages",
    path.resolve(pdfPath),
  ]);

  if (!/^\d+$/.test(result.stdout)) {
    throw new Error(`qpdf returned an invalid page count for ${pdfPath}.`);
  }

  const count = Number(result.stdout);

  if (!Number.isSafeInteger(count) || count < 1) {
    throw new Error(`PDF has an invalid page count: ${pdfPath}.`);
  }

  return count;
}

export async function mergeSigningPackagePdfs({
  documentPaths,
  certificatePath,
  outputPath,
  qpdfPath = process.env.QPDF_PATH || "qpdf",
}) {
  if (
    !Array.isArray(documentPaths) ||
    documentPaths.length < 1 ||
    documentPaths.length > 10 ||
    documentPaths.some((item) => typeof item !== "string" || !item.trim())
  ) {
    throw serviceError("Between 1 and 10 ordered PDF paths are required.");
  }

  if (
    typeof certificatePath !== "string" ||
    !certificatePath.trim() ||
    typeof outputPath !== "string" ||
    !outputPath.trim() ||
    typeof qpdfPath !== "string" ||
    !qpdfPath.trim()
  ) {
    throw serviceError("The certificate, output, and qpdf paths are required.");
  }

  const orderedInputs = [
    ...documentPaths.map((item) => path.resolve(item)),
    path.resolve(certificatePath),
  ];

  const resolvedOutput = path.resolve(outputPath);

  if (orderedInputs.includes(resolvedOutput)) {
    throw serviceError("The final package output must not overwrite an input PDF.");
  }

  const inputPageCounts = await Promise.all(
    orderedInputs.map((item) => readPdfPageCount(qpdfPath, item))
  );

  const expectedPageCount = inputPageCounts.reduce(
    (total, count) => total + count,
    0
  );

  const args = [
    "--empty",
    "--pages",
    ...orderedInputs,
    "--",
    resolvedOutput,
  ];

  await runQpdf(qpdfPath, args);

  await runQpdf(qpdfPath, [
    "--check",
    resolvedOutput,
  ]);

  const actualPageCount = await readPdfPageCount(
    qpdfPath,
    resolvedOutput
  );

  if (actualPageCount !== expectedPageCount) {
    throw new Error(
      `Merged PDF page count mismatch: expected ${expectedPageCount}, received ${actualPageCount}.`
    );
  }

  return {
    outputPath: resolvedOutput,
    pageCount: actualPageCount,
  };
}
