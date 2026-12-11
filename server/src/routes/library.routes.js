import express from "express";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import multer from "multer";
import { prisma } from "../lib/prisma.js";
import { findDuplicateDocument, getDocumentTitle, getDocumentDescription } from "../services/document-title.service.js";
import { enqueueDocumentProcessingJob } from "../services/document-processing-lease.service.js";
import { authenticateToken } from "../middleware/auth.middleware.js";
import { requirePermission } from "../middleware/authorization.middleware.js";
import {
  uploadStoredFile,
  deleteStoredObject,
  downloadStoredObjectToFile,
} from "../services/storage.service.js";

const router = express.Router();
const MAX_FILE_SIZE = 1024 * 1024 * 1024;
const uploadDirectory = path.join(tmpdir(), "diraflow-library-uploads");
const allowedTypes = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "text/plain",
]);

const upload = multer({
  storage: multer.diskStorage({
    destination(_req, _file, callback) {
      fs.mkdir(uploadDirectory, { recursive: true })
        .then(() => callback(null, uploadDirectory))
        .catch(callback);
    },
    filename(_req, file, callback) {
      callback(null, `${randomUUID()}${path.extname(file.originalname).toLowerCase()}`);
    },
  }),
  limits: { fileSize: MAX_FILE_SIZE, files: 1 },
  fileFilter(_req, file, callback) {
    if (!allowedTypes.has(file.mimetype)) {
      return callback(new Error("Only PDF, DOCX and TXT files are supported."));
    }
    callback(null, true);
  },
});

function getScope(req) {
  if (!req.organizationId || !req.workspaceId) {
    throw new Error("Validated organisation and workspace context is missing.");
  }
  return { organizationId: req.organizationId, workspaceId: req.workspaceId };
}
function publicMediaAsset(asset) {
  if (!asset) return null;

  return {
    id: asset.id,
    originalFilename: asset.originalFilename,
    mimeType: asset.mimeType,
    sizeBytes: String(asset.sizeBytes),
    status: asset.status,
    createdAt: asset.createdAt,
    updatedAt: asset.updatedAt,
  };
}

function publicLibraryItem(item) {
  return {
    id: item.id,
    title: item.title,
    description: item.description,
    type: item.type,
    status: item.status,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    versions: (item.versions || []).map((version) => ({
      id: version.id,
      versionNumber: version.versionNumber,
      role: version.role,
      parentVersionId: version.parentVersionId,
      notes: version.notes,
      createdAt: version.createdAt,
      mediaAsset: publicMediaAsset(version.mediaAsset),
    })),
  };
}

function safeFilename(value) {
  return path.basename(value || "document")
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, "_")
    .slice(0, 200);
}

router.post(
  "/upload",
  authenticateToken,
  requirePermission("library.create"),
  upload.single("file"),
  async (req, res) => {
    let storageKey;
    let asset;
    

    try {
      const scope = getScope(req);
      if (!req.file) {
        return res.status(400).json({ success: false, message: "A document file is required." });
      }

      const originalFilename = safeFilename(req.file.originalname);
      const title = String(req.body.title || getDocumentTitle(originalFilename)).trim().slice(0, 200);
      if (!title) {
        return res.status(400).json({ success: false, message: "A title is required." });
      }

      const duplicate = await findDuplicateDocument({ prisma, scope, title, originalFilename });
      if (duplicate) {
        return res.status(409).json({
          success: false,
          code: "DUPLICATE_DOCUMENT",
          message: "A document with this title already exists in " + duplicate.location + ": " + duplicate.title + ".",
          duplicate,
        });
      }

      storageKey = `org/${scope.organizationId}/workspace/${scope.workspaceId}/${randomUUID()}`;
      asset = await prisma.mediaAsset.create({
        data: {
          ...scope,
          uploadedById: req.user.id,
          storageKey,
          originalFilename,
          mimeType: req.file.mimetype,
          sizeBytes: BigInt(req.file.size),
          status: "PENDING_UPLOAD",
        },
      });

      await uploadStoredFile({
        key: storageKey,
        filePath: req.file.path,
        contentType: req.file.mimetype,
        metadata: { originalFilename, ...scope },
      });
     
      const item = await prisma.$transaction(async (tx) => {
        const availableAsset = await tx.mediaAsset.update({
          where: { id: asset.id },
          data: { status: "AVAILABLE" },
        });
        return tx.libraryItem.create({
          data: {
            ...scope,
            createdById: req.user.id,
            title,
            description: String(req.body.description || getDocumentDescription(originalFilename, req.file.mimetype)).trim().slice(0, 2000),
            type: "SCRIPT",
            status: "ACTIVE",
            versions: {
              create: {
                mediaAssetId: availableAsset.id,
                createdById: req.user.id,
                versionNumber: 1,
                role: "ORIGINAL",
                notes: "Original uploaded source document",
              },
            },
          },
          include: { versions: { include: { mediaAsset: true } } },
        });
      });

     return res.status(201).json({ success: true, item: publicLibraryItem(item) });
    } catch (error) {
      if (storageKey) {
        await deleteStoredObject({ key: storageKey }).catch(() => {});
      }
      if (asset) {
        await prisma.mediaAsset.delete({ where: { id: asset.id } }).catch(() => {});
      }
      console.error("Library upload failed:", error);
      return res.status(500).json({
        success: false,
        message: "The document could not be saved to the Library.",
      });
    } finally {
      if (req.file?.path) await fs.unlink(req.file.path).catch(() => {});
    }
  }
);

router.post(
  "/import-asset",
  authenticateToken,
  requirePermission("library.create"),
  async (req, res) => {
    try {
      const scope = getScope(req);
      const assetId = String(req.body?.assetId || "").trim();

      if (!assetId) {
        return res.status(400).json({ success: false, message: "A Media Library asset ID is required." });
      }

      const asset = await prisma.mediaAsset.findFirst({
        where: { id: assetId, ...scope, status: "AVAILABLE" },
      });

      if (!asset) {
        return res.status(404).json({ success: false, message: "Available Media Library asset not found in this workspace." });
      }

      if (!allowedTypes.has(asset.mimeType)) {
        return res.status(400).json({ success: false, message: "Only PDF, DOCX and TXT documents can be imported." });
      }

      const title = String(req.body?.title || getDocumentTitle(asset.originalFilename)).trim().slice(0, 200);

      if (!title) {
        return res.status(400).json({ success: false, message: "A Library title is required." });
      }

      const result = await prisma.$transaction(
        async (tx) => {
          const existing = await tx.libraryVersion.findFirst({
            where: {
              mediaAssetId: asset.id,
              libraryItem: { ...scope, status: "ACTIVE" },
            },
            include: {
              libraryItem: {
                include: {
                  versions: {
                    orderBy: { versionNumber: "asc" },
                    include: { mediaAsset: true },
                  },
                },
              },
            },
          });

          if (existing) return { item: existing.libraryItem, reused: true };

          const duplicate = await findDuplicateDocument({ prisma: tx, scope, title, originalFilename: asset.originalFilename, excludeMediaAssetId: asset.id });
          if (duplicate) return { duplicate };

          const item = await tx.libraryItem.create({
            data: {
              ...scope,
              createdById: req.user.id,
              title,
              description: getDocumentDescription(asset.originalFilename, asset.mimeType),
              type: "SCRIPT",
              status: "ACTIVE",
              versions: {
                create: {
                  mediaAssetId: asset.id,
                  createdById: req.user.id,
                  versionNumber: 1,
                  role: "ORIGINAL",
                  notes: "Imported from the existing Media Library asset.",
                },
              },
            },
            include: {
              versions: {
                orderBy: { versionNumber: "asc" },
                include: { mediaAsset: true },
              },
            },
          });

          return { item, reused: false };
        },
        { isolationLevel: "Serializable" }
      );

      if (result.duplicate) {
        return res.status(409).json({
          success: false,
          code: "DUPLICATE_DOCUMENT",
          message: "A document with this title already exists in " + result.duplicate.location + ": " + result.duplicate.title + ".",
          duplicate: result.duplicate,
        });
      }

      return res.status(result.reused ? 200 : 201).json({
        success: true,
        reused: result.reused,
        item: publicLibraryItem(result.item),
      });
    } catch (error) {
      console.error("Media Library import failed:", error);
      return res.status(500).json({
        success: false,
        message: "The Media Library asset could not be imported.",
      });
    }
  }
);

router.get(
  "/",
  authenticateToken,
  requirePermission("library.read"),
  async (req, res) => {
    try {
      const items = await prisma.libraryItem.findMany({
        where: { ...getScope(req), status: "ACTIVE" },
        include: {
          versions: {
            orderBy: { versionNumber: "desc" },
            take: 1,
            include: { mediaAsset: true },
          },
        },
        orderBy: { updatedAt: "desc" },
      });
      return res.json({ success: true, items: items.map(publicLibraryItem) });
    } catch (error) {
      console.error("Library listing failed:", error);
      return res.status(500).json({ success: false, message: "Could not retrieve Library items." });
    }
  }
);

router.get(
  "/:itemId",
  authenticateToken,
  requirePermission("library.read"),
  async (req, res) => {
    try {
      const item = await prisma.libraryItem.findFirst({
        where: { id: req.params.itemId, ...getScope(req), status: "ACTIVE" },
        include: {
          versions: {
            orderBy: { versionNumber: "asc" },
            include: { mediaAsset: true },
          },
        },
      });
      if (!item) {
        return res.status(404).json({ success: false, message: "Library item not found." });
      }
      return res.json({ success: true, item: publicLibraryItem(item) });
    } catch (error) {
      console.error("Library item retrieval failed:", error);
      return res.status(500).json({ success: false, message: "Could not retrieve Library item." });
    }
  }
);

router.get(
  "/versions/:versionId/download",
  authenticateToken,
  requirePermission("library.read"),
  async (req, res) => {
    let filePath;
    try {
      const version = await prisma.libraryVersion.findFirst({
        where: {
          id: req.params.versionId,
          libraryItem: { ...getScope(req), status: "ACTIVE" },
          mediaAsset: { status: "AVAILABLE" },
        },
        include: { mediaAsset: true },
      });
      if (!version) {
        return res.status(404).json({ success: false, message: "Library version not found." });
      }

      filePath = path.join(tmpdir(), `diraflow-library-${randomUUID()}`);
      await downloadStoredObjectToFile({
        key: version.mediaAsset.storageKey,
        filePath,
        overwrite: true,
      });
      res.download(filePath, safeFilename(version.mediaAsset.originalFilename), async () => {
        await fs.unlink(filePath).catch(() => {});
      });
    } catch (error) {
      if (filePath) await fs.unlink(filePath).catch(() => {});
      console.error("Library download failed:", error);
      if (!res.headersSent) {
        return res.status(500).json({ success: false, message: "Could not download Library version." });
      }
    }
  }
);
router.post(
  "/:itemId/extract",
  authenticateToken,
  requirePermission("library.create"),
  async (req, res) => {
    try {
      const scope = getScope(req);

      const item = await prisma.libraryItem.findFirst({
        where: {
          id: req.params.itemId,
          ...scope,
          status: "ACTIVE",
        },
        include: {
          versions: {
            where: {
              role: "ORIGINAL",
              mediaAsset: { status: "AVAILABLE" },
            },
            take: 1,
            include: { mediaAsset: true },
          },
        },
      });

      if (!item || !item.versions.length) {
        return res.status(404).json({
          success: false,
          message: "Available original document not found.",
        });
      }

      const source = item.versions[0].mediaAsset;

      const queued = await enqueueDocumentProcessingJob({
        ...scope,
        requestedById: req.user.id,
        sourceMediaAssetId: source.id,
      });

      if (!queued) {
        return res.status(404).json({
          success: false,
          message: "Available original document not found in this workspace.",
        });
      }

      return res.status(202).json({
        success: true,
        job: { id: queued.job.id, status: queued.job.status },
        message: queued.reused
          ? "Document extraction is already queued or processing."
          : "Document extraction has been queued.",
      });
    } catch (error) {
      console.error("Document extraction queue failed:", error);
      return res.status(500).json({
        success: false,
        message: "Could not queue document extraction.",
      });
    }
  }
);
router.post(
  "/:itemId/projects/:projectId",
  requirePermission("library.create"),
  requirePermission("content.create"),
  async (req, res) => {
    try {
      const { organizationId, workspaceId } = getScope(req);
      const userId = req.user?.id ?? req.user?.userId ?? req.userId;

      if (!userId) {
        return res.status(403).json({ error: "Authenticated user required." });
      }

      const result = await prisma.$transaction(async (tx) => {
        const item = await tx.libraryItem.findFirst({
          where: {
            id: req.params.itemId,
            organizationId,
            workspaceId,
          },
          select: { id: true },
        });

        if (!item) {
          const error = new Error("Library item not found in this workspace.");
          error.statusCode = 404;
          throw error;
        }

        const project = await tx.videoProject.findFirst({
          where: {
            id: req.params.projectId,
            organizationId,
            workspaceId,
          },
          select: { id: true },
        });

        if (!project) {
          const error = new Error("Video project not found in this workspace.");
          error.statusCode = 404;
          throw error;
        }

        return tx.videoProjectLibraryItem.upsert({
          where: {
            projectId_libraryItemId: {
              projectId: project.id,
              libraryItemId: item.id,
            },
          },
          create: {
            projectId: project.id,
            libraryItemId: item.id,
            addedById: userId,
          },
          update: {},
        });
      });

      return res.status(200).json({
        success: true,
        association: result,
      });
    } catch (error) {
      const status = Number.isInteger(error.statusCode) ? error.statusCode : 500;

      if (status >= 500) {
        console.error("Library project association error:", error);
      }

      return res.status(status).json({
        error: status >= 500
          ? "Could not link Library item to project."
          : error.message,
      });
    }
  }
);
router.get(
  "/jobs/:jobId",
  authenticateToken,
  requirePermission("library.read"),
  async (req, res) => {
    try {
      const job = await prisma.documentProcessingJob.findFirst({
        where: { id: req.params.jobId, ...getScope(req) },
      });

      if (!job) {
        return res.status(404).json({ success: false, message: "Processing job not found." });
      }

      const checkpoint = job.checkpoint;
      const progress =
        checkpoint?.format === "PDF" &&
        Number.isInteger(checkpoint.totalPages) &&
        Number.isInteger(checkpoint.completedPages)
          ? {
              format: "PDF",
              totalPages: checkpoint.totalPages,
              completedPages: checkpoint.completedPages,
              completedBatches: checkpoint.completedBatches || 0,
              batchSize: checkpoint.batchSize || 50,
              percent: checkpoint.totalPages
                ? Math.round((checkpoint.completedPages / checkpoint.totalPages) * 100)
                : 0,
            }
          : null;

      let extractedVersion = null;

      if (job.status === "COMPLETED" && job.outputMediaAssetId) {
        extractedVersion = await prisma.libraryVersion.findFirst({
          where: {
            mediaAssetId: job.outputMediaAssetId,
            role: "EXTRACTED",
            libraryItem: { ...getScope(req), status: "ACTIVE" },
          },
          select: { id: true, libraryItemId: true, versionNumber: true },
        });
      }

      return res.json({
        success: true,
        job: {
          id: job.id,
          status: job.status,
          error: job.errorMessage || null,
          errorCode: job.errorCode || null,
          progress,
          createdAt: job.createdAt,
          updatedAt: job.updatedAt,
          heartbeatAt: job.heartbeatAt,
          leaseExpiresAt: job.leaseExpiresAt,
          attemptCount: job.attemptCount,
          maxAttempts: job.maxAttempts,
          extractedVersion,
        },
      });
    } catch (error) {
      console.error("Document processing status failed:", error);
      return res.status(500).json({ success: false, message: "Could not retrieve processing status." });
    }
  }
);

router.get(
  "/versions/:versionId/text",
  authenticateToken,
  requirePermission("library.read"),
  async (req, res) => {
    let filePath;

    try {
      const version = await prisma.libraryVersion.findFirst({
        where: {
          id: req.params.versionId,
          role: "EXTRACTED",
          libraryItem: { ...getScope(req), status: "ACTIVE" },
          mediaAsset: { status: "AVAILABLE" },
        },
        include: { mediaAsset: true },
      });

      if (!version) {
        return res.status(404).json({ success: false, message: "Extracted text version not found." });
      }

      filePath = path.join(tmpdir(), "diraflow-extracted-" + randomUUID() + ".txt");

      await downloadStoredObjectToFile({
        key: version.mediaAsset.storageKey,
        filePath,
        overwrite: true,
      });

      const text = await fs.readFile(filePath, "utf8");
      const wordCount = text.trim().split(/\s+/).filter(Boolean).length;

      return res.json({
        success: true,
        versionId: version.id,
        libraryItemId: version.libraryItemId,
        fileName: version.mediaAsset.originalFilename,
        text,
        wordCount,
      });
    } catch (error) {
      console.error("Extracted text retrieval failed:", error);
      return res.status(500).json({ success: false, message: "Could not retrieve extracted text." });
    } finally {
      if (filePath) await fs.unlink(filePath).catch(() => {});
    }
  }
);

router.post(
  "/:itemId/prepare",
  authenticateToken,
  requirePermission("library.create"),
  async (req, res) => {
    let filePath;
    let storageKey;
    let asset;

    try {
      const scope = getScope(req);
      const text = typeof req.body?.text === "string" ? req.body.text : "";
      const parentVersionId = req.body?.parentVersionId;

      if (!text.trim() || Buffer.byteLength(text, "utf8") > 50 * 1024 * 1024) {
        return res.status(400).json({
          success: false,
          message: "Prepared script must contain text and be no larger than 50 MB.",
        });
      }

      if (!parentVersionId) {
        return res.status(400).json({
          success: false,
          message: "The extracted source version is required.",
        });
      }

      const item = await prisma.libraryItem.findFirst({
        where: { id: req.params.itemId, ...scope, status: "ACTIVE" },
      });

      if (!item) {
        return res.status(404).json({ success: false, message: "Library item not found." });
      }

      const parent = await prisma.libraryVersion.findFirst({
        where: {
          id: parentVersionId,
          libraryItemId: item.id,
          role: "EXTRACTED",
        },
      });

      if (!parent) {
        return res.status(400).json({
          success: false,
          message: "The selected extracted version does not belong to this Library item.",
        });
      }

      const latest = await prisma.libraryVersion.findFirst({
        where: { libraryItemId: item.id },
        orderBy: { versionNumber: "desc" },
        select: { versionNumber: true },
      });

      filePath = path.join(tmpdir(), `diraflow-prepared-${randomUUID()}.txt`);
      await fs.writeFile(filePath, text, "utf8");

      const originalName = safeFilename(`${item.title}-prepared.txt`);
      storageKey = `org/${scope.organizationId}/workspace/${scope.workspaceId}/${randomUUID()}`;

      asset = await prisma.mediaAsset.create({
        data: {
          ...scope,
          uploadedById: req.user.id,
          storageKey,
          originalFilename: originalName,
          mimeType: "text/plain",
          sizeBytes: BigInt(Buffer.byteLength(text, "utf8")),
          status: "PENDING_UPLOAD",
        },
      });

      await uploadStoredFile({
        key: storageKey,
        filePath,
        contentType: "text/plain",
        metadata: { originalFilename: originalName, ...scope },
      });

      const version = await prisma.$transaction(async (tx) => {
        await tx.mediaAsset.update({
          where: { id: asset.id },
          data: { status: "AVAILABLE" },
        });

        return tx.libraryVersion.create({
          data: {
            libraryItemId: item.id,
            mediaAssetId: asset.id,
            createdById: req.user.id,
            versionNumber: (latest?.versionNumber || 0) + 1,
            role: "PREPARED",
            parentVersionId: parent.id,
            notes: "Reviewed and prepared script.",
          },
          include: { mediaAsset: true },
        });
      });

      return res.status(201).json({
        success: true,
        version: {
          id: version.id,
          versionNumber: version.versionNumber,
          role: version.role,
          parentVersionId: version.parentVersionId,
          mediaAsset: publicMediaAsset(version.mediaAsset),
        },
      });
    } catch (error) {
      if (storageKey) {
        await deleteStoredObject({ key: storageKey }).catch(() => {});
      }
      if (asset) {
        await prisma.mediaAsset.delete({ where: { id: asset.id } }).catch(() => {});
      }

      console.error("Prepared script save failed:", error);
      return res.status(500).json({
        success: false,
        message: "Could not save the prepared script.",
      });
    } finally {
      if (filePath) await fs.unlink(filePath).catch(() => {});
    }
  }
);

export default router;



