import express from "express";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import multer from "multer";
import { prisma } from "../lib/prisma.js";
import { downloadStoredObjectToFile } from "../services/storage.service.js";
import { authenticateToken } from "../middleware/auth.middleware.js";
import { createRequireSigningPermission } from "../middleware/signing-authorization.middleware.js";
import { createRequireOrganizationSigningAccess } from "../middleware/organization-signing-access.middleware.js";
import {
  startSigningFiling,
  completeSigningFiling,
} from "../services/signing-filing.service.js";

const MAX_EVIDENCE_BYTES = 25 * 1024 * 1024;
const uploadDirectory = path.join(tmpdir(), "diraflow-signing-uploads");

function filingErrorStatus(error) {
  if (error?.code === "INVALID_INPUT" || error?.code === "INVALID_EVIDENCE") {
    return 400;
  }
  if (error?.code === "NOT_FOUND") return 404;

  if (
    error?.code === "SIGNERS_INCOMPLETE" ||
    error?.code === "DISTRIBUTION_INCOMPLETE" ||
    error?.code === "FINAL_DOCUMENT_UNAVAILABLE" ||
    error?.code === "INVALID_ENVELOPE_STATUS" ||
    error?.code === "FILING_ALREADY_STARTED" ||
    error?.code === "FILING_NOT_IN_PROGRESS" ||
    error?.code === "GOVERNANCE_WORKFLOW_CLOSED" ||
    error?.code === "TRANSACTION_RETRIES_EXHAUSTED"
  ) {
    return 409;
  }

  return 500;
}

function sendFilingError(res, error, fallbackMessage) {
  const status = filingErrorStatus(error);

  if (status === 500) {
    console.error("Signing e-filing request failed:", error);
    return res.status(500).json({
      success: false,
      message: fallbackMessage,
    });
  }

  return res.status(status).json({
    success: false,
    code: error.code,
    message: error.message,
  });
}

async function removeTemporaryUpload(file) {
  if (!file?.path) return;
  await fs.unlink(file.path).catch((error) => {
    if (error.code !== "ENOENT") {
      console.error("Could not remove temporary filing evidence:", error);
    }
  });
}

export function createSigningFilingEvidenceDownloadHandler({
  prismaClient = prisma,
  download = downloadStoredObjectToFile,
} = {}) {
  return async function signingFilingEvidenceDownloadHandler(req, res) {
    let temporaryDirectory;

    try {
      const organizationId = req.organizationId;
      const envelopeId = req.params.envelopeId;

      const filingRecord = await prismaClient.filingRecord.findFirst({
        where: {
          envelopeId,
          status: "FILED",
          envelope: {
            organizationId,
            ...(req.workspaceId ? { workspaceId: req.workspaceId } : {}),
          },
        },
        select: {
          evidenceStorageKey: true,
          evidenceSha256: true,
        },
      });

      const expectedPrefix =
        `org/${organizationId}/signing/filing-evidence/${envelopeId}/`;

      if (
        !filingRecord?.evidenceStorageKey ||
        !filingRecord.evidenceStorageKey.startsWith(expectedPrefix) ||
        !/^[a-f0-9]{64}$/i.test(filingRecord.evidenceSha256 || "")
      ) {
        return res.status(404).json({
          success: false,
          message: "Filing evidence was not found.",
        });
      }

      temporaryDirectory = await fs.mkdtemp(
        path.join(tmpdir(), "diraflow-filing-download-")
      );

      const filePath = path.join(temporaryDirectory, "filing-evidence.pdf");

      await download({
        key: filingRecord.evidenceStorageKey,
        filePath,
      });

      const contents = await fs.readFile(filePath);
      const actualSha256 = createHash("sha256")
        .update(contents)
        .digest("hex");

      if (actualSha256 !== filingRecord.evidenceSha256.toLowerCase()) {
        throw new Error("Filing evidence checksum verification failed.");
      }

      return res.download(
        filePath,
        "filing-evidence.pdf",
        async (error) => {
          if (temporaryDirectory) {
            await fs.rm(temporaryDirectory, {
              recursive: true,
              force: true,
            }).catch((cleanupError) => {
              console.error(
                "Could not remove temporary filing download:",
                cleanupError
              );
            });
          }

          if (error && !res.headersSent) {
            console.error("Filing evidence response failed:", error);
            res.status(500).json({
              success: false,
              message: "The filing evidence could not be downloaded.",
            });
          }
        }
      );
    } catch (error) {
      if (temporaryDirectory) {
        await fs.rm(temporaryDirectory, {
          recursive: true,
          force: true,
        }).catch(() => {});
      }

      console.error("Filing evidence download failed:", error);

      if (!res.headersSent) {
        return res.status(500).json({
          success: false,
          message: "The filing evidence could not be downloaded.",
        });
      }
    }
  };
}
export function createSigningFilingStartHandler({
  start = startSigningFiling,
  prismaClient = prisma,
} = {}) {
  return async function signingFilingStartHandler(req, res) {
    try {
      const result = await start({
        organizationId: req.organizationId,
        envelopeId: req.params.envelopeId,
        startedById: req.user.id,
        prismaClient,
      });

      return res.status(200).json({ success: true, ...result });
    } catch (error) {
      return sendFilingError(
        res,
        error,
        "The e-filing process could not be started."
      );
    }
  };
}

export function createSigningFilingCompleteHandler({
  complete = completeSigningFiling,
  prismaClient = prisma,
} = {}) {
  return async function signingFilingCompleteHandler(req, res) {
    try {
      if (!req.file) {
        return res.status(400).json({
          success: false,
          code: "INVALID_EVIDENCE",
          message: "A PDF filing evidence document is required.",
        });
      }

      const result = await complete({
        organizationId: req.organizationId,
        envelopeId: req.params.envelopeId,
        filedById: req.user.id,
        filingReference: req.body?.filingReference,
        filingDestination: req.body?.filingDestination,
        notes: req.body?.notes,
        evidenceDocument: req.file,
        prismaClient,
      });

      return res.status(200).json({ success: true, ...result });
    } catch (error) {
      return sendFilingError(
        res,
        error,
        "The e-filing completion could not be recorded."
      );
    } finally {
      await removeTemporaryUpload(req.file);
    }
  };
}

const storage = multer.diskStorage({
  destination(_req, _file, callback) {
    fs.mkdir(uploadDirectory, { recursive: true })
      .then(() => callback(null, uploadDirectory))
      .catch(callback);
  },
  filename(_req, _file, callback) {
    callback(null, `${randomUUID()}.pdf`);
  },
});

const evidenceUpload = multer({
  storage,
  limits: {
    fileSize: MAX_EVIDENCE_BYTES,
    files: 1,
  },
  fileFilter(_req, file, callback) {
    if (file.mimetype !== "application/pdf") {
      const error = new Error("Filing evidence must be a PDF.");
      error.code = "SIGNING_INVALID_FILE_TYPE";
      return callback(error);
    }
    return callback(null, true);
  },
});

const router = express.Router();
const requireOrganizationSigningHistoryAccess = createRequireOrganizationSigningAccess();
const requireFilingAdmin = createRequireSigningPermission(
  "signing.documents.distribute",
  { organizationAdminOnly: true }
);

router.post(
  "/envelopes/:envelopeId/filing/start",
  authenticateToken,
  requireFilingAdmin,
  createSigningFilingStartHandler()
);

router.get(
  "/envelopes/:envelopeId/filing/evidence",
  authenticateToken,
  requireOrganizationSigningHistoryAccess,
  createSigningFilingEvidenceDownloadHandler()
);
router.post(
  "/envelopes/:envelopeId/filing/complete",
  authenticateToken,
  requireFilingAdmin,
  evidenceUpload.single("evidence"),
  createSigningFilingCompleteHandler()
);

router.use((error, _req, res, _next) => {
  if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({
      success: false,
      message: "Filing evidence must not exceed 25 MB.",
    });
  }

  if (error?.code === "SIGNING_INVALID_FILE_TYPE") {
    return res.status(400).json({
      success: false,
      code: error.code,
      message: error.message,
    });
  }

  console.error("Signing filing upload failed:", error);
  return res.status(500).json({
    success: false,
    message: "The filing evidence upload could not be processed.",
  });
});

export default router;



