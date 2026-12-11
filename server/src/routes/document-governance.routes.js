import express from "express";
import { createReadStream } from "node:fs";
import multer from "multer";
import { randomUUID } from "node:crypto";
import { mkdir, unlink } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { authenticateToken } from "../middleware/auth.middleware.js";
import { prisma } from "../lib/prisma.js";
import {
  createRequireDocumentGovernancePermission,
} from "../middleware/document-governance-authorization.middleware.js";
import {
  listDocumentGovernanceWorkflows,
} from "../services/document-governance-list.service.js";
import {
  decideDocumentGovernanceStage,
} from "../services/document-governance-approval.service.js";
import {
  requestDocumentGovernanceReturnOtp,
  verifyDocumentGovernanceReturnOtp,
  prepareDocumentGovernanceReturnDownload,
  recordDocumentGovernanceReturnDownloadEvent,
} from "../services/document-governance-return-access.service.js";
import {
  createDocumentGovernanceTemplate,
  createDocumentGovernanceTemplateVersion,
  DocumentGovernanceTemplateError,
} from "../services/document-governance-template.service.js";
import {
  createDocumentGovernanceWorkflow,
  DocumentGovernanceWorkflowError,
} from "../services/document-governance-workflow.service.js";
import {
  DocumentGovernanceApproverResolutionError,
} from "../services/document-governance-template-resolver.service.js";



const signatureUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 2 * 1024 * 1024,
    files: 1,
    fields: 6,
    parts: 7,
    fieldSize: 16 * 1024,
  },
  fileFilter(_req, file, callback) {
    if (!["image/png", "image/jpeg"].includes(file.mimetype)) {
      const error = new Error("Signature must be a PNG or JPEG image.");
      error.statusCode = 415;
      return callback(error);
    }

    return callback(null, true);
  },
});

export function receiveDocumentGovernanceSignature(req, res, next) {
  signatureUpload.single("signature")(req, res, (error) => {
    if (!error) return next();

    if (error instanceof multer.MulterError) {
      const tooLarge = error.code === "LIMIT_FILE_SIZE";

      return res.status(tooLarge ? 413 : 400).json({
        success: false,
        message: tooLarge
          ? "Signature image must not exceed 2 MB."
          : "Invalid signature upload.",
      });
    }

    return res.status(error.statusCode || 400).json({
      success: false,
      message: error.statusCode === 415
        ? error.message
        : "Signature upload could not be processed.",
    });
  });
}

export function createDocumentGovernanceListHandler({
  list = listDocumentGovernanceWorkflows,
} = {}) {
  return async function documentGovernanceListHandler(req, res) {
    try {
      const workflows = await list({
        organizationId: req.organizationId,
        workspaceId: req.workspaceId,
      });

      return res.status(200).json({
        success: true,
        workflows,
        limit: 100,
      });
    } catch (error) {
      if (error.statusCode) {
        return res.status(error.statusCode).json({
          success: false,
          message: error.message,
        });
      }

      console.error("Document governance list failed:", error);

      return res.status(500).json({
        success: false,
        message: "Document governance workflows could not be loaded.",
      });
    }
  };
}

export function createDocumentGovernanceDecisionHandler({
  decide = decideDocumentGovernanceStage,
  prismaClient = prisma,
} = {}) {
  return async function documentGovernanceDecisionHandler(req, res) {
    let signaturePlacement = null;

    if (req.body?.signaturePlacement) {
      try {
        signaturePlacement = JSON.parse(req.body.signaturePlacement);
      } catch {
        return res.status(400).json({
          success: false,
          message: "Signature placement must be valid JSON.",
        });
      }
    }

    try {
      const action = await decide({
        workflowId: req.params.workflowId,
        stageId: req.params.stageId,
        userId: req.user.id,
        organizationId: req.organizationId,
        workspaceId: req.workspaceId,
        decision: req.body?.decision,
        reason: req.body?.reason || null,
        signerName: req.body?.signerName || null,
        signerEmail: req.body?.signerEmail || null,
        signatureKind: req.body?.signatureKind || null,
        signaturePlacement,
        signatureBuffer: req.file?.buffer || null,
        signatureMimeType: req.file?.mimetype || null,
        prismaClient,
      });

      const safeAction = action?.signatureImageSizeBytes === undefined
        ? action
        : {
            ...action,
            signatureImageSizeBytes:
              action.signatureImageSizeBytes?.toString() ?? null,
          };

      return res.status(200).json({
        success: true,
        action: safeAction,
      });
    } catch (error) {
      if (error.statusCode) {
        return res.status(error.statusCode).json({
          success: false,
          message: error.message,
          code: error.code,
        });
      }

      console.error("Document governance decision failed:", error);

      return res.status(500).json({
        success: false,
        message: "The document governance decision could not be completed.",
      });
    }
  };
}

function sendReturnAccessError(res, error, fallbackMessage) {
  if (error?.statusCode) {
    return res.status(error.statusCode).json({
      success: false,
      message: error.message,
      code: error.code,
    });
  }

  console.error("Document governance return access failed:", error);

  return res.status(500).json({
    success: false,
    message: fallbackMessage,
  });
}

export function createDocumentGovernanceReturnOtpRequestHandler({
  requestOtp = requestDocumentGovernanceReturnOtp,
} = {}) {
  return async function documentGovernanceReturnOtpRequestHandler(req, res) {
    try {
      const result = await requestOtp({ token: req.body?.token });

      return res.status(200).json({
        success: true,
        ...result,
      });
    } catch (error) {
      return sendReturnAccessError(
        res,
        error,
        "The document return verification code could not be requested."
      );
    }
  };
}

export function createDocumentGovernanceReturnOtpVerifyHandler({
  verifyOtp = verifyDocumentGovernanceReturnOtp,
} = {}) {
  return async function documentGovernanceReturnOtpVerifyHandler(req, res) {
    try {
      const result = await verifyOtp({
        token: req.body?.token,
        challengeId: req.body?.challengeId,
        otp: req.body?.otp,
      });

      return res.status(200).json({
        success: true,
        ...result,
      });
    } catch (error) {
      return sendReturnAccessError(
        res,
        error,
        "The document return verification could not be completed."
      );
    }
  };
}

export function createDocumentGovernanceReturnDownloadHandler({
  prepareDownload = prepareDocumentGovernanceReturnDownload,
  recordDownloadEvent = recordDocumentGovernanceReturnDownloadEvent,
} = {}) {
  return async function documentGovernanceReturnDownloadHandler(req, res) {
    let prepared;

    try {
      prepared = await prepareDownload({
        downloadToken: req.body?.downloadToken,
      });
    } catch (error) {
      return sendReturnAccessError(
        res,
        error,
        "The returned document could not be prepared for download."
      );
    }

    let settled = false;

    const cleanup = async () => {
      try {
        await prepared.cleanup();
      } catch (error) {
        console.error("Document governance return temporary-file cleanup failed:", error);
      }
    };

    const recordOutcome = async (eventType) => {
      try {
        await recordDownloadEvent({
          returnId: prepared.returnId,
          eventType,
          ipAddress: req.ip || null,
          userAgent: req.get?.("user-agent") || null,
        });
      } catch (error) {
        console.error("Document governance return download event failed:", error);
      }
    };

    const settle = async (eventType) => {
      if (settled) return;
      settled = true;
      await recordOutcome(eventType);
      await cleanup();
    };

    const safeFilename = String(prepared.filename || "returned-document.pdf")
      .replace(/[^\x20-\x7E]/g, "_")
      .replace(/["\\]/g, "_");

    try {
      const stream = createReadStream(prepared.filePath);

      res.status(200);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Cache-Control", "private, no-store, no-cache, must-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${safeFilename}"; filename*=UTF-8''${encodeURIComponent(prepared.filename || "returned-document.pdf")}`
      );
      res.setHeader("Content-Length", String(prepared.sizeBytes));

      res.once("finish", () => {
        void settle("RETURN_DOWNLOAD_COMPLETED");
      });

      res.once("close", () => {
        if (!res.writableFinished) {
          void settle("RETURN_DOWNLOAD_FAILED");
        }
      });

      stream.once("error", (error) => {
        if (settled) return;

        void (async () => {
          await settle("RETURN_DOWNLOAD_FAILED");

          if (res.headersSent) {
            res.destroy(error);
          } else {
            res.status(500).json({
              success: false,
              message: "The returned document could not be streamed.",
            });
          }
        })();
      });

      stream.pipe(res);
    } catch (error) {
      await settle("RETURN_DOWNLOAD_FAILED");

      if (res.headersSent) {
        res.destroy(error);
        return;
      }

      return res.status(500).json({
        success: false,
        message: "The returned document could not be streamed.",
      });
    }
  };
}

const governanceDocumentUploadDirectory = path.join(
  tmpdir(),
  "diraflow-document-governance-uploads",
);

const documentGovernanceDocumentUpload = multer({
  storage: multer.diskStorage({
    destination(_req, _file, callback) {
      mkdir(governanceDocumentUploadDirectory, { recursive: true })
        .then(() => callback(null, governanceDocumentUploadDirectory))
        .catch(callback);
    },
    filename(_req, _file, callback) {
      callback(null, `${randomUUID()}.pdf`);
    },
  }),
  limits: {
    fileSize: 500 * 1024 * 1024,
    files: 1,
    fields: 12,
    parts: 13,
    fieldSize: 64 * 1024,
  },
  fileFilter(_req, file, callback) {
    if (file.mimetype !== "application/pdf") {
      const error = new Error("Only PDF documents can be submitted.");
      error.statusCode = 415;
      return callback(error);
    }
    return callback(null, true);
  },
});

export function receiveDocumentGovernanceDocument(req, res, next) {
  documentGovernanceDocumentUpload.single("document")(req, res, (error) => {
    if (!error) return next();

    if (error instanceof multer.MulterError) {
      const status = error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
      return res.status(status).json({
        success: false,
        message: status === 413
          ? "The PDF document exceeds the 500 MB upload limit."
          : "The document upload could not be processed.",
      });
    }

    const status = error.statusCode === 415 ? 415 : 400;
    return res.status(status).json({
      success: false,
      message: error.statusCode === 415
        ? error.message
        : "The document upload could not be processed.",
    });
  });
}

function documentGovernanceWorkflowErrorStatus(error) {
  const workflowStatuses = {
    INVALID_INPUT: 400,
    INVALID_DOCUMENT: 400,
    INVALID_ACTOR_CASE: 400,
    PROFILE_MISMATCH: 400,
    TEMPLATE_HAS_NO_STAGES: 422,
    INVALID_TEMPLATE_ORDER: 422,
    ORGANIZATION_UNAVAILABLE: 404,
    WORKSPACE_UNAVAILABLE: 404,
    TEMPLATE_UNAVAILABLE: 404,
    ACTOR_UNAVAILABLE: 404,
    CREATOR_UNAVAILABLE: 403,
    CREATOR_NOT_ORGANIZATION_MEMBER: 403,
    CREATOR_NOT_WORKSPACE_MEMBER: 403,
    TRANSACTION_RETRIES_EXHAUSTED: 409,
    DATABASE_REQUIRED: 500,
    STORAGE_REQUIRED: 500,
    INVALID_APPROVER_RESOLVER: 500,
  };

  const resolverStatuses = {
    INVALID_INPUT: 400,
    INVALID_STAGE: 400,
    INVALID_SCOPE: 400,
    ORGANIZATION_UNAVAILABLE: 404,
    WORKSPACE_UNAVAILABLE: 404,
    APPROVER_NOT_FOUND: 422,
    APPROVER_AMBIGUOUS: 409,
    APPROVER_INVALID: 409,
  };

  if (error instanceof DocumentGovernanceWorkflowError) {
    return workflowStatuses[error.code] ?? null;
  }

  if (error instanceof DocumentGovernanceApproverResolutionError) {
    return resolverStatuses[error.code] ?? 400;
  }

  return null;
}

export function createDocumentGovernanceWorkflowHandler({
  createWorkflow = createDocumentGovernanceWorkflow,
  prismaClient = prisma,
} = {}) {
  return async function documentGovernanceWorkflowCreateHandler(req, res) {
    try {
      if (!req.file) {
        return res.status(400).json({
          success: false,
          message: "Choose a PDF document to start the workflow.",
        });
      }

      let actorCase = null;

      if (req.body?.actorCase !== undefined && req.body.actorCase !== "") {
        try {
          actorCase = typeof req.body.actorCase === "string"
            ? JSON.parse(req.body.actorCase)
            : req.body.actorCase;
        } catch {
          return res.status(400).json({
            success: false,
            message: "Actor case details must be valid JSON.",
          });
        }

        if (
          !actorCase ||
          typeof actorCase !== "object" ||
          Array.isArray(actorCase)
        ) {
          return res.status(400).json({
            success: false,
            message: "Actor case details must be a JSON object.",
          });
        }
      }

      const workflow = await createWorkflow({
        organizationId: req.organizationId,
        workspaceId: req.workspaceId,
        createdById: req.user.id,
        templateVersionId: req.body?.templateVersionId,
        title: req.body?.title,
        description: req.body?.description ?? null,
        sourceModule: req.body?.sourceModule,
        sourceRecordType: req.body?.sourceRecordType,
        sourceRecordId: req.body?.sourceRecordId,
        document: req.file,
        actorId: req.body?.actorId ?? null,
        actorCase,
        prismaClient,
      });

      return res.status(201).json({
        success: true,
        workflow,
      });
    } catch (error) {
      const status = documentGovernanceWorkflowErrorStatus(error);

      if (status && status < 500) {
        return res.status(status).json({
          success: false,
          message: error.message,
          code: error.code,
        });
      }

      console.error(
        "[Document Governance] Workflow creation failed:",
        error,
      );

      return res.status(500).json({
        success: false,
        message: "The document governance workflow could not be created.",
      });
    } finally {
      if (req.file?.path) {
        await unlink(req.file.path).catch((error) => {
          if (error.code !== "ENOENT") {
            console.error(
              "[Document Governance] Temporary upload cleanup failed:",
              error,
            );
          }
        });
      }
    }
  };
}
function templateErrorStatus(error) {
  if (error instanceof DocumentGovernanceTemplateError) {
    const statuses = {
      INVALID_INPUT: 400,
      INVALID_STAGES: 400,
      INVALID_STAGE_ORDER: 400,
      INVALID_SCOPE: 400,
      INVALID_PROFILE: 400,
      APPROVER_ROLE_NOT_FOUND: 400,
      ORGANIZATION_UNAVAILABLE: 404,
      CREATOR_UNAVAILABLE: 403,
      CREATOR_NOT_MEMBER: 403,
      TEMPLATE_UNAVAILABLE: 404,
      TRANSACTION_RETRY_EXHAUSTED: 409,
    };

    return statuses[error.code] || 400;
  }

  if (error?.code === "P2002") return 409;
  return null;
}

function sendTemplateError(res, error, fallbackMessage) {
  const status = templateErrorStatus(error);

  if (status) {
    return res.status(status).json({
      success: false,
      message: status === 409 && error?.code === "P2002"
        ? "A template with this name already exists."
        : error.message,
      code: error.code || null,
    });
  }

  console.error("Document governance template operation failed:", error);

  return res.status(500).json({
    success: false,
    message: fallbackMessage,
  });
}

export function createDocumentGovernanceTemplateHandler({
  createTemplate = createDocumentGovernanceTemplate,
  prismaClient = prisma,
} = {}) {
  return async function documentGovernanceTemplateCreateHandler(req, res) {
    try {
      const template = await createTemplate({
        organizationId: req.organizationId,
        createdById: req.user.id,
        name: req.body?.name,
        description: req.body?.description ?? null,
        profile: req.body?.profile ?? "GENERAL",
        changeNote: req.body?.changeNote ?? null,
        stages: req.body?.stages,
        prismaClient,
      });

      return res.status(201).json({ success: true, template });
    } catch (error) {
      return sendTemplateError(
        res,
        error,
        "The document governance template could not be created."
      );
    }
  };
}

export function createDocumentGovernanceTemplateVersionHandler({
  createVersion = createDocumentGovernanceTemplateVersion,
  prismaClient = prisma,
} = {}) {
  return async function documentGovernanceTemplateVersionCreateHandler(req, res) {
    try {
      const version = await createVersion({
        organizationId: req.organizationId,
        templateId: req.params.templateId,
        createdById: req.user.id,
        changeNote: req.body?.changeNote ?? null,
        stages: req.body?.stages,
        prismaClient,
      });

      return res.status(201).json({ success: true, version });
    } catch (error) {
      return sendTemplateError(
        res,
        error,
        "The document governance template version could not be created."
      );
    }
  };
}
export function createDocumentGovernanceRouter({
  authenticate = authenticateToken,
  permissionDb = prisma,
  createWorkflow = createDocumentGovernanceWorkflow,
  prismaClient = prisma,
} = {}) {
  const router = express.Router();
  const requirePermission = (permissionName) =>
    createRequireDocumentGovernancePermission(permissionName, permissionDb);

  router.post(
    "/return/otp/request",
    createDocumentGovernanceReturnOtpRequestHandler()
  );

  router.post(
    "/return/otp/verify",
    createDocumentGovernanceReturnOtpVerifyHandler()
  );

  router.post(
    "/return/download",
    createDocumentGovernanceReturnDownloadHandler()
  );

  router.post(
    "/",
    authenticate,
    requirePermission("documents.governance.create"),
    receiveDocumentGovernanceDocument,
    createDocumentGovernanceWorkflowHandler({ createWorkflow, prismaClient }),
  );

  router.post(
    "/templates",
    authenticate,
    requirePermission("documents.governance.create"),
    createDocumentGovernanceTemplateHandler()
  );

  router.post(
    "/templates/:templateId/versions",
    authenticate,
    requirePermission("documents.governance.manage"),
    createDocumentGovernanceTemplateVersionHandler()
  );

  router.get(
    "/",
    authenticate,
    requirePermission("documents.governance.read"),
    createDocumentGovernanceListHandler()
  );

  router.post(
    "/:workflowId/stages/:stageId/decision",
    authenticate,
    requirePermission("documents.governance.approve"),
    receiveDocumentGovernanceSignature,
    createDocumentGovernanceDecisionHandler()
  );

  return router;
}

export default createDocumentGovernanceRouter();

