

import "dotenv/config";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path, { extname } from "node:path";

import { prisma } from "../lib/prisma.js";
import {
  claimNextDocumentProcessingJob,
  heartbeatDocumentProcessingJob,
  releaseDocumentProcessingJob,
} from "../services/document-processing-lease.service.js";
import {
  downloadStoredObjectToFile,
  uploadStoredFile,
  deleteStoredObject,
  verifyStoredObject,
} from "../services/storage.service.js";
import { extractDocumentText, openPdfDocument } from "../services/document-extraction.service.js";

const WORKER_ID = `${os.hostname()}-${process.pid}-${randomUUID()}`;
const LEASE_SECONDS = 120;
const HEARTBEAT_MS = 30000;
const POLL_MS = 3000;

let stopping = false;

async function extractPdfInBatches({ job, sourcePath, outputPath, workDir, isLeaseLost }) {
  const document = await openPdfDocument(sourcePath);

  try {
    const totalPages = document.totalPages;
    let checkpoint = job.checkpoint;

    if (!checkpoint) {
      checkpoint = {
        format: "PDF",
        totalPages,
        completedPages: 0,
        completedBatches: 0,
        batchSize: 50,
        batches: [],
      };
    }

    if (
      checkpoint.format !== "PDF" ||
      checkpoint.totalPages !== totalPages ||
      checkpoint.batchSize !== 50 ||
      !Array.isArray(checkpoint.batches) ||
      !Number.isInteger(checkpoint.completedPages) ||
      checkpoint.completedPages < 0 ||
      checkpoint.completedPages > totalPages ||
      !Number.isInteger(checkpoint.completedBatches) ||
      checkpoint.completedBatches !== checkpoint.batches.length
    ) {
      throw new Error("INVALID_DOCUMENT_EXTRACTION_CHECKPOINT");
    }

    let expectedStartPage = 1;

    for (let index = 0; index < checkpoint.batches.length; index++) {
      const batch = checkpoint.batches[index];
      const expectedEndPage = Math.min(expectedStartPage + 49, totalPages);

      if (
        batch.batchNumber !== index + 1 ||
        batch.startPage !== expectedStartPage ||
        batch.endPage !== expectedEndPage ||
        !Number.isInteger(batch.sizeBytes) ||
        batch.sizeBytes < 0 ||
        (batch.sizeBytes === 0 && batch.key !== null) ||
        (batch.sizeBytes > 0 && typeof batch.key !== "string")
      ) {
        throw new Error("INVALID_DOCUMENT_EXTRACTION_BATCH_CHECKPOINT");
      }

      if (batch.key) {
        await verifyStoredObject({
          key: batch.key,
          expectedSize: batch.sizeBytes,
          expectedContentType: "text/plain",
        });
      }

      expectedStartPage = batch.endPage + 1;
    }

    if (checkpoint.completedPages !== expectedStartPage - 1) {
      throw new Error("INVALID_DOCUMENT_EXTRACTION_CHECKPOINT");
    }

    while (checkpoint.completedPages < totalPages) {
      if (isLeaseLost()) throw new Error("DOCUMENT_JOB_LEASE_LOST");

      const startPage = checkpoint.completedPages + 1;
      const endPage = Math.min(startPage + 49, totalPages);
      const batchNumber = checkpoint.completedBatches + 1;
      const batchText = await document.extractPages(startPage, endPage);
      const batchPath = path.join(workDir, `batch-${batchNumber}.txt`);

      await writeFile(batchPath, batchText, "utf8");

      const sizeBytes = Buffer.byteLength(batchText, "utf8");
      const key = sizeBytes > 0
        ? `org/${job.organizationId}/workspace/${job.workspaceId}/document-extractions/${job.id}/batch-${String(batchNumber).padStart(4, "0")}.txt`
        : null;

      if (key) {
        await uploadStoredFile({
          key,
          filePath: batchPath,
          contentType: "text/plain",
          metadata: {
            documentProcessingJobId: job.id,
            batchNumber: String(batchNumber),
          },
        });

        await verifyStoredObject({
          key,
          expectedSize: sizeBytes,
          expectedContentType: "text/plain",
        });
      }

      if (isLeaseLost()) throw new Error("DOCUMENT_JOB_LEASE_LOST");

      const nextCheckpoint = {
        ...checkpoint,
        completedPages: endPage,
        completedBatches: batchNumber,
        batches: [
          ...checkpoint.batches,
          { batchNumber, startPage, endPage, key, sizeBytes },
        ],
      };

      const saved = await prisma.documentProcessingJob.updateMany({
        where: {
          id: job.id,
          leaseOwner: WORKER_ID,
          status: "PROCESSING",
          leaseExpiresAt: { gt: new Date() },
        },
        data: { checkpoint: nextCheckpoint },
      });

      if (saved.count !== 1) throw new Error("DOCUMENT_JOB_LEASE_LOST");

      checkpoint = nextCheckpoint;
      console.log(
        `Document job ${job.id}: PDF pages ${startPage}-${endPage} of ${totalPages} checkpointed.`
      );
    }

    await writeFile(outputPath, "", "utf8");

    let hasOutput = false;

    for (const batch of checkpoint.batches) {
      if (!batch.key) continue;

      const batchPath = path.join(workDir, `assemble-${batch.batchNumber}.txt`);

      await downloadStoredObjectToFile({
        key: batch.key,
        filePath: batchPath,
        overwrite: true,
      });

      const batchText = await readFile(batchPath, "utf8");

      if (!batchText.trim()) continue;

      if (hasOutput) await appendFile(outputPath, "\n\n", "utf8");

      await appendFile(outputPath, batchText, "utf8");
      hasOutput = true;
    }

    const text = await readFile(outputPath, "utf8");

    if (!text.trim()) throw new Error("NO_SELECTABLE_PDF_TEXT");

    return { format: "PDF", text };
  } finally {
    await document.close();
  }
}
async function processJob(job) {
  const workDir = await mkdtemp(
    path.join(os.tmpdir(), "diraflow-document-")
  );

  const sourcePath = path.join(workDir, "source");
  const outputPath = path.join(workDir, "extracted.txt");

  let outputKey = null;
  let outputAssetId = null;
  let heartbeatLost = false;
  let heartbeatRunning = false;

  const heartbeat = setInterval(async () => {
    if (heartbeatRunning || heartbeatLost) return;
    heartbeatRunning = true;

    try {
      const alive = await heartbeatDocumentProcessingJob({
        jobId: job.id,
        workerId: WORKER_ID,
        leaseSeconds: LEASE_SECONDS,
      });

      if (!alive) heartbeatLost = true;
    } catch (error) {
      console.error("Document heartbeat failed:", error);
      heartbeatLost = true;
    } finally {
      heartbeatRunning = false;
    }
  }, HEARTBEAT_MS);

  heartbeat.unref();

  try {
    const source = job.sourceMediaAsset;

    if (!source || source.status !== "AVAILABLE") {
      throw new Error("SOURCE_MEDIA_ASSET_UNAVAILABLE");
    }

    const originalVersion = await prisma.libraryVersion.findFirst({
      where: {
        mediaAssetId: source.id,
        role: "ORIGINAL",
        libraryItem: {
          organizationId: job.organizationId,
          workspaceId: job.workspaceId,
          status: "ACTIVE",
        },
      },
    });

    if (!originalVersion) {
      throw new Error("SOURCE_LIBRARY_VERSION_NOT_FOUND");
    }

    await downloadStoredObjectToFile({
      key: source.storageKey,
      filePath: sourcePath,
      overwrite: true,
    });

    const isPdf = extname(source.originalFilename || "").toLowerCase() === ".pdf";

    const extracted = isPdf
      ? await extractPdfInBatches({
          job, sourcePath, outputPath, workDir,
          isLeaseLost: () => heartbeatLost || stopping,
        })
      : await extractDocumentText(sourcePath, source.originalFilename);

    if (!isPdf) await writeFile(outputPath, extracted.text, "utf8");

    if (heartbeatLost || stopping) {
      throw new Error("DOCUMENT_JOB_LEASE_LOST");
    }

    outputKey =
      `org/${job.organizationId}/workspace/${job.workspaceId}/${randomUUID()}`;

    const outputAsset = await prisma.mediaAsset.create({
      data: {
        organizationId: job.organizationId,
        workspaceId: job.workspaceId,
        uploadedById: job.requestedById,
        storageKey: outputKey,
        originalFilename:
          `${path.parse(source.originalFilename || "document").name}-extracted.txt`,
        mimeType: "text/plain",
        sizeBytes: BigInt(Buffer.byteLength(extracted.text, "utf8")),
        status: "PENDING_UPLOAD",
      },
    });

    outputAssetId = outputAsset.id;

    await uploadStoredFile({
      key: outputKey,
      filePath: outputPath,
      contentType: "text/plain",
      metadata: {
        sourceMediaAssetId: source.id,
        operation: "EXTRACT_TEXT",
      },
    });

    if (heartbeatLost || stopping) {
      throw new Error("DOCUMENT_JOB_LEASE_LOST");
    }

    await prisma.$transaction(async (tx) => {
      const completed = await tx.documentProcessingJob.updateMany({
        where: {
          id: job.id,
          leaseOwner: WORKER_ID,
          status: "PROCESSING",
          leaseExpiresAt: { gt: new Date() },
        },
        data: {
          status: "COMPLETED",
          outputMediaAssetId: outputAssetId,
          completedAt: new Date(),
          leaseOwner: null,
          leaseExpiresAt: null,
          heartbeatAt: null,
          errorCode: null,
          errorMessage: null,
        },
      });

      if (completed.count !== 1) {
        throw new Error("DOCUMENT_JOB_LEASE_LOST");
      }

      await tx.mediaAsset.update({
        where: { id: outputAssetId },
        data: { status: "AVAILABLE" },
      });

      const latestVersion = await tx.libraryVersion.aggregate({
        where: {
          libraryItemId: originalVersion.libraryItemId,
        },
        _max: { versionNumber: true },
      });

      await tx.libraryVersion.create({
        data: {
          libraryItemId: originalVersion.libraryItemId,
          mediaAssetId: outputAssetId,
          createdById: job.requestedById,
          versionNumber: (latestVersion._max.versionNumber || 0) + 1,
          role: "EXTRACTED",
          parentVersionId: originalVersion.id,
          notes: `Text extracted from original ${extracted.format} document.`,
        },
      });
    });

    console.log(`Document job completed: ${job.id}`);
  } catch (error) {
    console.error(`Document job interrupted or failed: ${job.id}`, error);

    const leaseLost =
      error.message === "DOCUMENT_JOB_LEASE_LOST" ||
      heartbeatLost ||
      stopping;

    if (leaseLost) {
      try {
        await releaseDocumentProcessingJob({
          jobId: job.id,
          workerId: WORKER_ID,
          errorMessage: "Document worker interrupted; job will resume from its last checkpoint.",
        });
      } catch (releaseError) {
        console.error("Document job release failed:", releaseError);
      }
    } else {
      const failed = await prisma.documentProcessingJob.updateMany({
        where: {
          id: job.id,
          leaseOwner: WORKER_ID,
          status: "PROCESSING",
        },
        data: {
          status: "FAILED",
          leaseOwner: null,
          leaseExpiresAt: null,
          heartbeatAt: null,
          errorCode: String(error.message || "DOCUMENT_PROCESSING_FAILED").slice(0, 100),
          errorMessage: String(error.message || error).slice(0, 1000),
        },
      });

      if (failed.count === 1) {
        if (outputKey) {
          try {
            await deleteStoredObject({ key: outputKey });
          } catch (cleanupError) {
            console.error("Output storage cleanup failed:", cleanupError);
          }
        }

        if (outputAssetId) {
          await prisma.mediaAsset.deleteMany({
            where: { id: outputAssetId },
          });
        }
      }
    }
  } finally {
    clearInterval(heartbeat);
    await rm(workDir, { recursive: true, force: true });
  }
}

async function startWorker() {
  console.log(`Document worker started: ${WORKER_ID}`);

  while (!stopping) {
    try {
      const job = await claimNextDocumentProcessingJob({
        workerId: WORKER_ID,
        leaseSeconds: LEASE_SECONDS,
      });

      if (job) {
        await processJob(job);
      } else {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      }
    } catch (error) {
      console.error("Document worker error:", error);
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  }

  console.log("Document worker stopped.");
}

process.on("SIGINT", () => {
  stopping = true;
});

process.on("SIGTERM", () => {
  stopping = true;
});

startWorker()
  .catch((error) => {
    console.error("Document worker startup failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
