import { createHash } from "node:crypto";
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

function safeText(value, font) {
  const text = String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[^\S ]+/g, " ")
    .trim();

  try {
    font.encodeText(text);
    return text;
  } catch {
    const fallback = text.normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^\x20-\x7E]/g, "?");

    font.encodeText(fallback);
    return fallback;
  }
}

function wrapText(text, font, fontSize, maxWidth) {
  const words = text.split(/\s+/).filter(Boolean);
  const lines = [];
  let current = "";

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;

    if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
    }
  }

  if (current) lines.push(current);
  return lines.length ? lines : [""];
}

export async function generateSigningEvidencePdf({
  originalPdfBuffer,
  envelope,
  signatureEvents,
}) {
  if (!Buffer.isBuffer(originalPdfBuffer) || originalPdfBuffer.length < 5) {
    throw serviceError("The original agreement PDF is missing or invalid.");
  }

  if (
    !envelope ||
    typeof envelope.reference !== "string" ||
    typeof envelope.title !== "string" ||
    !/^[a-f0-9]{64}$/i.test(envelope.documentSha256 ?? "")
  ) {
    throw serviceError("The agreement metadata is incomplete.");
  }

  if (!Array.isArray(signatureEvents) || signatureEvents.length === 0) {
    throw serviceError("No recorded signature evidence is available.");
  }

  const originalHash = createHash("sha256")
    .update(originalPdfBuffer)
    .digest("hex");

  if (originalHash !== envelope.documentSha256.toLowerCase()) {
    throw serviceError("The original agreement checksum does not match.");
  }

  const orderedEvents = [...signatureEvents].sort(
    (a, b) => new Date(a.signedAt) - new Date(b.signedAt)
  );

  for (const event of orderedEvents) {
    if (
      typeof event.signerName !== "string" ||
      !event.signerName.trim() ||
      !/^[a-f0-9]{64}$/i.test(event.documentSha256 ?? "") ||
      event.documentSha256.toLowerCase() !== originalHash ||
      !event.signedAt ||
      Number.isNaN(new Date(event.signedAt).getTime()) ||
      typeof event.verificationMethod !== "string" ||
      typeof event.signingIntent !== "string"
    ) {
      throw serviceError("A signature evidence record is incomplete or inconsistent.");
    }
  }

  let pdf;
  try {
    pdf = await PDFDocument.load(originalPdfBuffer, {
      updateMetadata: false,
    });
  } catch {
    throw serviceError("The original agreement is not a readable PDF.");
  }

  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const boldFont = await pdf.embedFont(StandardFonts.HelveticaBold);

  pdf.setTitle(`${envelope.title} - Signature Evidence`);
  pdf.setSubject(`Electronic signing evidence for ${envelope.reference}`);
  pdf.setKeywords(["DiraFlow", "signing evidence", envelope.reference]);

  const pageWidth = 595.28;
  const pageHeight = 841.89;
  const margin = 48;
  const contentWidth = pageWidth - margin * 2;
  const bodySize = 10;
  const lineHeight = 15;
  const ink = rgb(0.12, 0.15, 0.20);
  const muted = rgb(0.35, 0.39, 0.45);

  let page;
  let y;

  function newCertificatePage() {
    page = pdf.addPage([pageWidth, pageHeight]);
    y = pageHeight - margin;

    page.drawText("SIGNATURE EVIDENCE CERTIFICATE", {
      x: margin,
      y,
      size: 16,
      font: boldFont,
      color: ink,
    });

    y -= 28;

    page.drawText("DiraFlow electronic signing record", {
      x: margin,
      y,
      size: 10,
      font,
      color: muted,
    });

    y -= 30;

    page.drawLine({
      start: { x: margin, y },
      end: { x: pageWidth - margin, y },
      thickness: 1,
      color: muted,
    });

    y -= 25;
  }

  function drawWrapped(label, value, options = {}) {
    const labelFont = options.bold ? boldFont : font;
    const labelText = safeText(label, labelFont);
    const valueText = safeText(value, font);
    const labelSize = options.labelSize ?? bodySize;
    const valueSize = options.valueSize ?? bodySize;

    page.drawText(labelText, {
      x: margin,
      y,
      size: labelSize,
      font: labelFont,
      color: ink,
    });
    y -= lineHeight;

    const lines = wrapText(valueText, font, valueSize, contentWidth);

    for (const line of lines) {
      if (y < margin + 55) {
        newCertificatePage();
      }

      page.drawText(line, {
        x: margin,
        y,
        size: valueSize,
        font,
        color: ink,
      });
      y -= lineHeight;
    }

    y -= 7;
  }

  newCertificatePage();

  drawWrapped("Agreement reference", envelope.reference, { bold: true });
  drawWrapped("Agreement title", envelope.title);
  drawWrapped("Original document SHA-256", originalHash);
  drawWrapped(
    "Original document filename",
    envelope.documentFilename || "Not recorded"
  );
  drawWrapped(
    "Certificate generated (UTC)",
    new Date().toISOString()
  );

  y -= 8;
  drawWrapped("RECORDED SIGNATURES", `${orderedEvents.length} signature record(s)`, {
    bold: true,
  });

  for (let index = 0; index < orderedEvents.length; index += 1) {
    const event = orderedEvents[index];

    if (y < margin + 170) {
      newCertificatePage();
    }

    drawWrapped(`SIGNER ${index + 1}`, event.signerName, { bold: true });
    drawWrapped(
      "Signed at (UTC)",
      new Date(event.signedAt).toISOString()
    );
    drawWrapped("Verification method", event.verificationMethod);
    drawWrapped("Signing intent", event.signingIntent);
    drawWrapped("Document SHA-256 at signing", event.documentSha256);
    y -= 8;
  }

  if (y < margin + 100) {
    newCertificatePage();
  }

  page.drawLine({
    start: { x: margin, y },
    end: { x: pageWidth - margin, y },
    thickness: 1,
    color: muted,
  });
  y -= 20;

  const notice = [
    "This certificate records electronic signing events associated with the",
    "original agreement identified by the SHA-256 hash above.",
    "It is an evidence record and does not constitute a cryptographic PDF",
    "digital signature or independent government identity verification.",
  ];

  for (const line of notice) {
    page.drawText(line, {
      x: margin,
      y,
      size: 8,
      font,
      color: muted,
    });
    y -= 12;
  }

  const output = await pdf.save();
  return Buffer.from(output);
}
