import { readFile, stat } from "node:fs/promises";
import { extname } from "node:path";
import { createRequire } from "node:module";
import mammoth from "mammoth";

const require = createRequire(import.meta.url);
const pdfParse = require("pdf-parse/lib/pdf-parse.js");
const PDFJS = require("pdf-parse/lib/pdf.js/v1.10.100/build/pdf.js");

const MAX_EXTRACTION_BYTES = 50 * 1024 * 1024;
const PDF_BATCH_SIZE = 50;

export async function openPdfDocument(filePath) {
  const fileInfo = await stat(filePath);

  if (fileInfo.size > MAX_EXTRACTION_BYTES) {
    throw new Error("DOCUMENT_EXCEEDS_EXTRACTION_LIMIT");
  }

  const buffer = await readFile(filePath);

  if (!buffer.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
    throw new Error("INVALID_PDF_DOCUMENT");
  }

  PDFJS.disableWorker = true;
  const document = await PDFJS.getDocument(buffer);

  return {
    totalPages: document.numPages,

    async extractPages(startPage, endPage) {
      if (
        !Number.isInteger(startPage) ||
        !Number.isInteger(endPage) ||
        startPage < 1 ||
        endPage < startPage ||
        endPage > document.numPages ||
        endPage - startPage + 1 > PDF_BATCH_SIZE
      ) {
        throw new Error("INVALID_PDF_PAGE_RANGE");
      }

      const pages = [];

      for (let pageNumber = startPage; pageNumber <= endPage; pageNumber++) {
        const page = await document.getPage(pageNumber);
        const content = await page.getTextContent({
          normalizeWhitespace: false,
          disableCombineTextItems: false,
        });

        let lastY;
        let pageText = "";

        for (const item of content.items) {
          if (lastY === item.transform[5] || !lastY) {
            pageText += item.str;
          } else {
            pageText += "\n" + item.str;
          }

          lastY = item.transform[5];
        }

        pages.push(pageText);
      }

      return pages.join("\n\n");
    },

    async close() {
      await document.destroy();
    },
  };
}

export async function extractDocumentText(filePath, originalFilename) {
  const extension = extname(originalFilename || "").toLowerCase();

  if (![".docx", ".pdf", ".txt"].includes(extension)) {
    throw new Error("UNSUPPORTED_DOCUMENT_FORMAT");
  }

  const fileInfo = await stat(filePath);

  if (fileInfo.size > MAX_EXTRACTION_BYTES) {
    throw new Error("DOCUMENT_EXCEEDS_EXTRACTION_LIMIT");
  }

  let extractedText = "";

  if (extension === ".txt") {
    const buffer = await readFile(filePath);

    if (buffer.includes(0)) {
      throw new Error("INVALID_TEXT_DOCUMENT");
    }

    extractedText = buffer.toString("utf8");
  } else if (extension === ".pdf") {
    const buffer = await readFile(filePath);

    if (!buffer.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
      throw new Error("INVALID_PDF_DOCUMENT");
    }

    const parsed = await pdfParse(buffer);
    extractedText = parsed.text || "";
  } else {
    const buffer = await readFile(filePath, { flag: "r" });

    if (buffer.subarray(0, 2).toString() !== "PK") {
      throw new Error("INVALID_DOCX_DOCUMENT");
    }

    const parsed = await mammoth.extractRawText({ path: filePath });
    extractedText = parsed.value || "";
  }

  extractedText = extractedText
    .replace(/\r\n?/g, "\n")
    .replace(/\u0000/g, "")
    .trim();

  if (!extractedText) {
    throw new Error(
      extension === ".pdf"
        ? "NO_SELECTABLE_PDF_TEXT"
        : "NO_READABLE_DOCUMENT_TEXT"
    );
  }

  return {
    text: extractedText,
    format: extension.slice(1).toUpperCase(),
    characterCount: extractedText.length,
    wordCount: extractedText.split(/\s+/).filter(Boolean).length,
  };
}