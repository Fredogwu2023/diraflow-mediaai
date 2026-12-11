import { randomUUID } from "node:crypto";
import { prisma } from "../lib/prisma.js";

const ACTIVE_STATUSES = ["PROCESSING"];
const DEFAULT_LEASE_SECONDS = 120;

export async function enqueueDocumentProcessingJob({
  organizationId,
  workspaceId,
  requestedById,
  sourceMediaAssetId,
  prismaClient = prisma,
}) {
  if (!organizationId || !workspaceId || !requestedById || !sourceMediaAssetId) {
    throw new Error("Document job tenant, requester and source asset are required.");
  }

  return prismaClient.$transaction(async (tx) => {
    const source = await tx.$queryRaw`
      SELECT "id"
      FROM "MediaAsset"
      WHERE "id" = ${sourceMediaAssetId}
        AND "organizationId" = ${organizationId}
        AND "workspaceId" = ${workspaceId}
        AND "status" = 'AVAILABLE'
      FOR UPDATE
    `;

    if (source.length !== 1) {
      return null;
    }

    const existingJob = await tx.documentProcessingJob.findFirst({
      where: {
        organizationId,
        workspaceId,
        sourceMediaAssetId,
        operation: "EXTRACT_TEXT",
        status: { in: ["QUEUED", "PROCESSING"] },
      },
    });

    if (existingJob) {
      return { job: existingJob, reused: true };
    }

    const completedJob = await tx.documentProcessingJob.findFirst({
      where: {
        organizationId,
        workspaceId,
        sourceMediaAssetId,
        operation: "EXTRACT_TEXT",
        status: "COMPLETED",
        outputMediaAssetId: { not: null },
      },
      orderBy: { createdAt: "desc" },
    });

    if (completedJob) {
      return { job: completedJob, reused: true };
    }

    const job = await tx.documentProcessingJob.create({
      data: {
        organizationId,
        workspaceId,
        requestedById,
        sourceMediaAssetId,
        operation: "EXTRACT_TEXT",
        status: "QUEUED",
      },
    });

    return { job, reused: false };
  });
}

function validateLeaseSeconds(value) {
  if (!Number.isInteger(value) || value < 30 || value > 900) {
    throw new Error("Lease duration must be between 30 and 900 seconds.");
  }
}

function eligibleJobFilter(now) {
  return {
    OR: [
      { status: "QUEUED" },
      {
        status: { in: ACTIVE_STATUSES },
        leaseExpiresAt: { lte: now },
      },
    ],
  };
}

export async function claimNextDocumentProcessingJob({
  workerId = randomUUID(),
  leaseSeconds = DEFAULT_LEASE_SECONDS,
} = {}) {
  validateLeaseSeconds(leaseSeconds);

  if (!workerId) {
    throw new Error("Worker ID is required.");
  }

  const now = new Date();
  const leaseExpiresAt = new Date(now.getTime() + leaseSeconds * 1000);

  return prisma.$transaction(async (tx) => {
    const eligibleFilter = eligibleJobFilter(now);

    const candidates = await tx.documentProcessingJob.findMany({
      where: eligibleFilter,
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        status: true,
        attemptCount: true,
        maxAttempts: true,
      },
      take: 50,
    });

    for (const candidate of candidates) {
      if (candidate.status === "QUEUED" && candidate.attemptCount >= candidate.maxAttempts) {
        await tx.documentProcessingJob.updateMany({
          where: {
            id: candidate.id,
            status: candidate.status,
            attemptCount: candidate.attemptCount,
            maxAttempts: candidate.maxAttempts,
            ...eligibleFilter,
          },
          data: {
            status: "FAILED",
            leaseOwner: null,
            leaseExpiresAt: null,
            heartbeatAt: null,
            errorCode: "RETRY_LIMIT_EXCEEDED",
            errorMessage: "The document job exhausted its maximum attempts.",
          },
        });

        continue;
      }

      const claimed = await tx.documentProcessingJob.updateMany({
        where: {
          id: candidate.id,
          status: candidate.status,
          attemptCount: candidate.attemptCount,
          maxAttempts: candidate.maxAttempts,
          ...eligibleFilter,
        },
        data: {
          status: "PROCESSING",
          leaseOwner: workerId,
          leaseExpiresAt,
          heartbeatAt: now,
          ...(candidate.status === "QUEUED" ? { attemptCount: { increment: 1 } } : {}),
          errorCode: null,
          errorMessage: null,
        },
      });

      if (claimed.count !== 1) continue;

      return tx.documentProcessingJob.findUnique({
        where: { id: candidate.id },
        include: { sourceMediaAsset: true },
      });
    }

    return null;
  });
}

export async function heartbeatDocumentProcessingJob({
  jobId,
  workerId,
  leaseSeconds = DEFAULT_LEASE_SECONDS,
}) {
  validateLeaseSeconds(leaseSeconds);

  if (!jobId || !workerId) {
    throw new Error("Job ID and worker ID are required.");
  }

  const now = new Date();

  const result = await prisma.documentProcessingJob.updateMany({
    where: {
      id: jobId,
      leaseOwner: workerId,
      status: "PROCESSING",
      leaseExpiresAt: { gt: now },
    },
    data: {
      heartbeatAt: now,
      leaseExpiresAt: new Date(now.getTime() + leaseSeconds * 1000),
    },
  });

  return result.count === 1;
}

export async function releaseDocumentProcessingJob({
  jobId,
  workerId,
  errorMessage,
}) {
  if (!jobId || !workerId) {
    throw new Error("Job ID and worker ID are required.");
  }

  const result = await prisma.documentProcessingJob.updateMany({
    where: {
      id: jobId,
      leaseOwner: workerId,
      status: "PROCESSING",
    },
    data: {
      status: "QUEUED",
      leaseOwner: null,
      leaseExpiresAt: null,
      heartbeatAt: null,
      errorCode: "WORKER_RELEASED",
      errorMessage: errorMessage || "Worker released the document job.",
    },
  });

  return result.count === 1;
}