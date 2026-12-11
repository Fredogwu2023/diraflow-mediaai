import express from "express";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import multer from "multer";
import { authenticateToken } from "../middleware/auth.middleware.js";
import { createRequireSigningPermission } from "../middleware/signing-authorization.middleware.js";
import { createRequireOrganizationSigningAccess } from "../middleware/organization-signing-access.middleware.js";
import { createSigningEnvelope } from "../services/signing-envelope.service.js";
import { listSigningEnvelopes } from "../services/signing-envelope-list.service.js";
import {
  grantOrganizationSigningAccess,
  revokeOrganizationSigningAccess,
  listOrganizationSigningAccess,
} from "../services/organization-signing-access.service.js";
import { extractDocumentText } from "../services/document-extraction.service.js";
import {
  createActorSigningEmailOtp,
  verifyActorSigningEmailOtp,
} from "../services/actor-signing-identity.service.js";
import { completeActorSigning } from "../services/actor-signing-completion.service.js";

const router = express.Router();

const MAX_DOCUMENT_SIZE = 100 * 1024 * 1024;
const MAX_DOCUMENT_COUNT = 10;
const MAX_PACKAGE_SIZE = 500 * 1024 * 1024;
const uploadDirectory = path.join(tmpdir(), "diraflow-signing-uploads");

const upload = multer({
  storage: multer.diskStorage({
    destination(_req, _file, callback) {
      fs.mkdir(uploadDirectory, { recursive: true })
        .then(() => callback(null, uploadDirectory))
        .catch(callback);
    },
    filename(_req, _file, callback) {
      callback(null, `${randomUUID()}.pdf`);
    },
  }),
  limits: {
    fileSize: MAX_DOCUMENT_SIZE,
    files: MAX_DOCUMENT_COUNT,
  },
  fileFilter(_req, file, callback) {
    if (file.mimetype !== "application/pdf") {
      const error = new Error("Only PDF agreement files are supported.");
      error.code = "SIGNING_INVALID_FILE_TYPE";
      return callback(error);
    }

    return callback(null, true);
  },
});

async function cleanupRequestFiles(req) {
  const uploadedFiles = [
    ...(Array.isArray(req.files) ? req.files : []),
    ...(req.files && !Array.isArray(req.files)
      ? Object.values(req.files).flat()
      : []),
    ...(req.file ? [req.file] : []),
  ];

  await Promise.all(
    uploadedFiles
      .filter((file) => file?.path)
      .map((file) =>
        fs.unlink(file.path).catch((error) => {
          if (error.code !== "ENOENT") {
            console.error("Signing temporary file cleanup failed:", error);
          }
        })
      )
  );
}

function publicEnvelope(envelope) {
  return {
    ...envelope,
    participants: (envelope.participants || []).map((participant) => ({
      id: participant.id,
      name: participant.name,
      email: participant.email,
      signingOrder: participant.signingOrder,
      status: participant.status,
    })),
  };
}

export function sendUploadError(res, error) {
  if (error instanceof multer.MulterError) {
    if (error.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({
        success: false,
        message: "Each agreement PDF must not exceed 100 MB.",
      });
    }

    if (error.code === "LIMIT_FILE_COUNT") {
      return res.status(400).json({
        success: false,
        message: "A signing package may contain no more than 10 PDF files.",
      });
    }

    return res.status(400).json({
      success: false,
      message: "The multipart upload is invalid. Submit up to 10 PDF files in the 'files' field.",
    });
  }

  if (error.code === "SIGNING_INVALID_FILE_TYPE") {
    return res.status(400).json({
      success: false,
      message: "Only PDF agreement files are supported.",
    });
  }

  console.error("Signing upload storage failed:", error);

  return res.status(500).json({
    success: false,
    message: "The agreement upload could not be processed.",
  });
}

function isClientValidationError(message) {
  return [
    "Organisation and sender are required.",
    "A PDF agreement file is required.",
    "An envelope title is required.",
    "An Actor-linked envelope requires workspace context.",
    "The uploaded file does not contain a valid PDF signature.",
    "Each signatory must have a different email address.",
    "The combined PDF package must not exceed 500 MB.",
    "Document metadata must be an array.",
  ].includes(message) ||
    /^Provide between /.test(message) ||
    /^Document \d+ /.test(message) ||
    /^Signatory \d+ /.test(message);
}

export function createSigningEnvelopeListHandler({
  list = listSigningEnvelopes,
} = {}) {
  return async function signingEnvelopeListHandler(req, res) {
    try {
      const envelopes = await list({
        organizationId: req.organizationId,
        workspaceId: req.workspaceId || null,
      });

      return res.status(200).json({
        success: true,
        envelopes,
        limit: 100,
      });
    } catch (error) {
      if (error.statusCode) {
        return res.status(error.statusCode).json({
          success: false,
          message: error.message,
        });
      }

      console.error("Signing envelope list failed:", error);
      return res.status(500).json({
        success: false,
        message: "Signing envelopes could not be loaded.",
      });
    }
  };
}

export function createListOrganizationSigningAccessHandler({
  list = listOrganizationSigningAccess,
} = {}) {
  return async function listOrganizationSigningAccessHandler(req, res) {
    try {
      const result = await list({
        organizationId: req.organizationId,
        actingUserId: req.user.id,
      });

      return res.status(200).json({
        success: true,
        ...result,
      });
    } catch (error) {
      const statusCode = Number.isInteger(error?.statusCode)
        ? error.statusCode
        : 500;

      if (statusCode >= 500) {
        console.error("Organisation signing access list failed:", error);
      }

      return res.status(statusCode).json({
        success: false,
        message: statusCode >= 500
          ? "Signing-history access settings could not be loaded."
          : error.message,
      });
    }
  };
}
export function createGrantOrganizationSigningAccessHandler({
  grant = grantOrganizationSigningAccess,
} = {}) {
  return async function grantOrganizationSigningAccessHandler(req, res) {
    try {
      const result = await grant({
        organizationId: req.organizationId,
        actingUserId: req.user.id,
        targetUserId: req.params.userId,
        ipAddress: req.ip,
        userAgent: req.get?.("user-agent") ?? req.headers?.["user-agent"] ?? null,
      });

      return res.status(200).json({
        success: true,
        ...result,
      });
    } catch (error) {
      const statusCode = Number.isInteger(error?.statusCode)
        ? error.statusCode
        : 500;

      if (statusCode >= 500) {
        console.error("Organisation signing access grant failed:", error);
      }

      return res.status(statusCode).json({
        success: false,
        message: statusCode >= 500
          ? "Signing-history access could not be granted."
          : error.message,
      });
    }
  };
}

export function createRevokeOrganizationSigningAccessHandler({
  revoke = revokeOrganizationSigningAccess,
} = {}) {
  return async function revokeOrganizationSigningAccessHandler(req, res) {
    try {
      const result = await revoke({
        organizationId: req.organizationId,
        actingUserId: req.user.id,
        targetUserId: req.params.userId,
        ipAddress: req.ip,
        userAgent: req.get?.("user-agent") ?? req.headers?.["user-agent"] ?? null,
      });

      return res.status(200).json({
        success: true,
        ...result,
      });
    } catch (error) {
      const statusCode = Number.isInteger(error?.statusCode)
        ? error.statusCode
        : 500;

      if (statusCode >= 500) {
        console.error("Organisation signing access revocation failed:", error);
      }

      return res.status(statusCode).json({
        success: false,
        message: statusCode >= 500
          ? "Signing-history access could not be revoked."
          : error.message,
      });
    }
  };
}

const grantOrganizationSigningAccessHandler =
  createGrantOrganizationSigningAccessHandler();

const revokeOrganizationSigningAccessHandler =
  createRevokeOrganizationSigningAccessHandler();

const requireOrganizationSigningContext =
  createRequireOrganizationSigningAccess({
    requireAccess: false,
    ignoreWorkspace: true,
  });

const requireOrganizationSigningHistoryAccess =
  createRequireOrganizationSigningAccess();

const MAX_PREVIEW_DOCUMENT_SIZE = 25 * 1024 * 1024;

const previewUpload = multer({
  storage: multer.diskStorage({
    destination(_req, _file, callback) {
      fs.mkdir(uploadDirectory, { recursive: true })
        .then(() => callback(null, uploadDirectory))
        .catch(callback);
    },
    filename(_req, _file, callback) {
      callback(null, `${randomUUID()}.pdf`);
    },
  }),
  limits: {
    fileSize: MAX_PREVIEW_DOCUMENT_SIZE,
    files: 1,
  },
  fileFilter(_req, file, callback) {
    if (file.mimetype !== "application/pdf") {
      const error = new Error("Only PDF agreement files are supported.");
      error.code = "SIGNING_INVALID_FILE_TYPE";
      return callback(error);
    }
    return callback(null, true);
  },
});

export function createSigningDocumentPreviewHandler({
  extract = extractDocumentText,
} = {}) {
  return async function signingDocumentPreviewHandler(req, res) {
    try {
      if (!req.file?.path) {
        return res.status(400).json({
          success: false,
          message: "Select a PDF document to preview.",
        });
      }

      if (req.file.size > MAX_PREVIEW_DOCUMENT_SIZE) {
        return res.status(413).json({
          success: false,
          message: "The PDF must not exceed 25 MB.",
        });
      }

      try {
        const extracted = await extract(
          req.file.path,
          req.file.originalname || "document.pdf"
        );

        const description = String(extracted?.text || "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 500);

        return res.status(200).json({
          success: true,
          extractionAvailable: Boolean(description),
          description,
          message: description
            ? "Document text extracted."
            : "No selectable text was found. Enter a description manually if needed.",
        });
      } catch (error) {
        if (error?.message === "NO_SELECTABLE_PDF_TEXT") {
          return res.status(200).json({
            success: true,
            extractionAvailable: false,
            description: "",
            message: "No selectable text was found. Enter a description manually if needed.",
          });
        }

        if (
          error?.message === "INVALID_PDF_DOCUMENT" ||
          error?.message === "UNSUPPORTED_DOCUMENT_FORMAT"
        ) {
          return res.status(400).json({
            success: false,
            message: "The uploaded file is not a readable PDF.",
          });
        }

        console.error("Signing document preview extraction failed:", error);
        return res.status(500).json({
          success: false,
          message: "The PDF text preview could not be generated.",
        });
      }
    } finally {
      if (req.file?.path) {
        await fs.unlink(req.file.path).catch((error) => {
          if (error.code !== "ENOENT") {
            console.error("Signing preview temporary-file cleanup failed:", error);
          }
        });
      }
    }
  };
}

export function createActorSigningIdentityOtpRequestHandler({
  createOtp = createActorSigningEmailOtp,
} = {}) {
  return async function actorSigningIdentityOtpRequestHandler(req, res) {
    try {
      const result = await createOtp({
        organizationId: req.organizationId,
        workspaceId: req.workspaceId,
        envelopeId: req.params.envelopeId,
        participantId: req.params.participantId,
        userId: req.user?.id,
      });

      return res.status(200).json({
        success: true,
        ...result,
      });
    } catch (error) {
      const statusCode = Number.isInteger(error?.statusCode)
        ? error.statusCode
        : 500;

      if (statusCode >= 500) {
        console.error("Actor identity OTP request failed:", error);
      }

      return res.status(statusCode).json({
        success: false,
        message: statusCode >= 500
          ? "The identity verification request could not be processed."
          : error.message,
      });
    }
  };
}

export function createActorSigningIdentityOtpVerifyHandler({
  verifyOtp = verifyActorSigningEmailOtp,
} = {}) {
  return async function actorSigningIdentityOtpVerifyHandler(req, res) {
    try {
      const result = await verifyOtp({
        organizationId: req.organizationId,
        workspaceId: req.workspaceId,
        envelopeId: req.params.envelopeId,
        participantId: req.params.participantId,
        userId: req.user?.id,
        challengeId: req.body?.challengeId,
        otp: req.body?.otp,
      });

      return res.status(200).json({
        success: true,
        ...result,
      });
    } catch (error) {
      const statusCode = Number.isInteger(error?.statusCode)
        ? error.statusCode
        : 500;

      if (statusCode >= 500) {
        console.error("Actor identity OTP verification failed:", error);
      }

      return res.status(statusCode).json({
        success: false,
        message: statusCode >= 500
          ? "The identity verification request could not be processed."
          : error.message,
      });
    }
  };
}

export function createActorSigningCompletionHandler({
  completeSigning = completeActorSigning,
} = {}) {
  return async function actorSigningCompletionHandler(req, res) {
    try {
      const result = await completeSigning({
        organizationId: req.organizationId,
        workspaceId: req.workspaceId,
        envelopeId: req.params.envelopeId,
        participantId: req.params.participantId,
        userId: req.user?.id,
        challengeId: req.body?.challengeId,
        confirmSigning: req.body?.confirmSigning,
        ipAddress: req.ip,
        userAgent: req.get?.("user-agent") ?? req.headers?.["user-agent"] ?? null,
      });

      return res.status(200).json({
        success: true,
        ...result,
      });
    } catch (error) {
      const statusCode = Number.isInteger(error?.statusCode)
        ? error.statusCode
        : 500;

      if (statusCode >= 500) {
        console.error("Actor signing completion failed:", error);
      }

      return res.status(statusCode).json({
        success: false,
        message: statusCode >= 500
          ? "The Actor signing task could not be completed."
          : error.message,
      });
    }
  };
}

const actorSigningCompletionHandler =
  createActorSigningCompletionHandler();

const actorSigningIdentityOtpRequestHandler =
  createActorSigningIdentityOtpRequestHandler();

const actorSigningIdentityOtpVerifyHandler =
  createActorSigningIdentityOtpVerifyHandler();

router.post(
  "/actor-envelopes/:envelopeId/participants/:participantId/identity/otp/request",
  authenticateToken,
  createRequireSigningPermission("actors.contracts.sign"),
  actorSigningIdentityOtpRequestHandler,
);

router.post(
  "/actor-envelopes/:envelopeId/participants/:participantId/identity/otp/verify",
  authenticateToken,
  createRequireSigningPermission("actors.contracts.sign"),
  actorSigningIdentityOtpVerifyHandler,
);

router.post(
  "/actor-envelopes/:envelopeId/participants/:participantId/sign",
  authenticateToken,
  createRequireSigningPermission("actors.contracts.sign"),
  actorSigningCompletionHandler,
);
router.post(
  "/envelopes/preview",
  authenticateToken,
  createRequireSigningPermission("signing.envelopes.create", {
    organizationAdminOnly: true,
  }),
  (req, res) => {
    previewUpload.single("file")(req, res, async (uploadError) => {
      if (uploadError) {
        await cleanupRequestFiles(req);

        if (
          uploadError instanceof multer.MulterError &&
          uploadError.code === "LIMIT_FILE_SIZE"
        ) {
          return res.status(413).json({
            success: false,
            message: "The PDF must not exceed 25 MB.",
          });
        }

        return sendUploadError(res, uploadError);
      }

      return createSigningDocumentPreviewHandler()(req, res);
    });
  }
);

router.get(
  "/organization-access",
  authenticateToken,
  requireOrganizationSigningContext,
  createListOrganizationSigningAccessHandler(),
);
router.post(
  "/organization-access/:userId/grant",
  authenticateToken,
  requireOrganizationSigningContext,
  grantOrganizationSigningAccessHandler,
);

router.delete(
  "/organization-access/:userId",
  authenticateToken,
  requireOrganizationSigningContext,
  revokeOrganizationSigningAccessHandler,
);

router.get(
  "/envelopes",
  authenticateToken,
  requireOrganizationSigningHistoryAccess,
  createSigningEnvelopeListHandler()
);

router.post(
  "/envelopes",
  authenticateToken,
  createRequireSigningPermission("signing.envelopes.create", {
    organizationAdminOnly: true,
  }),
  (req, res) => {
    upload.fields([
      { name: "files", maxCount: MAX_DOCUMENT_COUNT },
      { name: "file", maxCount: MAX_DOCUMENT_COUNT },
    ])(req, res, async (uploadError) => {
      if (uploadError) {
        await cleanupRequestFiles(req);
        return sendUploadError(res, uploadError);
      }

      try {
        const uploadedFiles = [
          ...(req.files?.files || []),
          ...(req.files?.file || []),
        ];

        if (uploadedFiles.length < 1) {
          return res.status(400).json({
            success: false,
            message: "Provide at least one PDF in the 'files' field.",
          });
        }

        if (uploadedFiles.length > MAX_DOCUMENT_COUNT) {
          return res.status(400).json({
            success: false,
            message: "A signing package may contain no more than 10 PDF files.",
          });
        }

        const packageSize = uploadedFiles.reduce(
          (total, uploadedFile) => total + uploadedFile.size,
          0
        );

        if (packageSize > MAX_PACKAGE_SIZE) {
          return res.status(413).json({
            success: false,
            message: "The combined PDF package must not exceed 500 MB.",
          });
        }

        let participants;
        try {
          participants = JSON.parse(req.body.participants || "null");
        } catch {
          return res.status(400).json({
            success: false,
            message: "The participants field must contain valid JSON.",
          });
        }

        let documentMetadata;
        try {
          documentMetadata = req.body.documentMetadata
            ? JSON.parse(req.body.documentMetadata)
            : [];
        } catch {
          return res.status(400).json({
            success: false,
            message: "The documentMetadata field must contain valid JSON.",
          });
        }

        const envelope = await createSigningEnvelope({
          organizationId: req.organizationId,
          workspaceId: req.workspaceId || null,
          senderId: req.user.id,
          actorId: String(req.body.actorId || "").trim() || null,
          title: req.body.title,
          description: req.body.description,
          externalReference: req.body.externalReference,
          files: uploadedFiles,
          documentMetadata,
          participants,
        });

        return res.status(201).json({
          success: true,
          envelope: publicEnvelope(envelope),
        });
      } catch (error) {
        if (error.code === "P2002") {
          return res.status(409).json({
            success: false,
            message: "An envelope with this reference already exists.",
          });
        }

        if (error.message === "The Actor is not active in this organisation and workspace.") {
          return res.status(404).json({
            success: false,
            message: "The Actor was not found in the selected organisation and workspace.",
          });
        }

        if (isClientValidationError(error.message)) {
          return res.status(400).json({
            success: false,
            message: error.message,
          });
        }

        console.error("Signing envelope creation failed:", error);

        return res.status(500).json({
          success: false,
          message: "The signing envelope could not be created.",
        });
      } finally {
        await cleanupRequestFiles(req);
      }
    });
  }
);

// Handles errors passed by authentication or signing-permission middleware.
router.use((error, _req, res, _next) => {
  console.error("Signing route middleware failed:", error);

  return res.status(500).json({
    success: false,
    message: "The signing request could not be processed.",
  });
});

export default router;