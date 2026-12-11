import { randomUUID } from "node:crypto";
import { prisma } from "../lib/prisma.js";

const ACTIVE_STATUSES = [
  "CLAIMED",
  "RENDERING",
  "ASSEMBLING",
  "UPLOADING",
];

const DEFAULT_LEASE_SECONDS = 120;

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

export async function claimNextVideoRenderJob({
  workerId = randomUUID(),
  leaseSeconds = DEFAULT_LEASE_SECONDS,
  projectId,
  jobId,
  prismaClient = prisma,
} = {}) {
  validateLeaseSeconds(leaseSeconds);

  if (!workerId) {
    throw new Error("Worker ID is required.");
  }

  const now = new Date();
  const leaseExpiresAt = new Date(
    now.getTime() + leaseSeconds * 1000
  );

  return prismaClient.$transaction(async (tx) => {
    const eligibleFilter = { ...eligibleJobFilter(now), ...(projectId ? { projectId } : {}), ...(jobId ? { id: jobId } : {}) };

    // Find exhausted queued or abandoned jobs.
    const exhausted = await tx.videoRenderJob.findMany({
      where: eligibleFilter,
      select: {
        id: true,
        projectId: true,
        status: true,
        attemptCount: true,
        maxAttempts: true,
      },
      orderBy: { createdAt: "asc" },
      take: 50,
    });

    for (const item of exhausted) {
      if (item.attemptCount < item.maxAttempts) continue;

      const failed = await tx.videoRenderJob.updateMany({
        where: {
          id: item.id,
          status: item.status,
          attemptCount: item.attemptCount,
          maxAttempts: item.maxAttempts,
          ...eligibleFilter,
        },
        data: {
          status: "FAILED",
          leaseOwner: null,
          leaseExpiresAt: null,
          heartbeatAt: null,
          errorCode: "RETRY_LIMIT_EXCEEDED",
          errorMessage:
            "The render job exhausted its maximum number of attempts.",
        },
      });

      if (failed.count === 1) {
        await tx.videoProject.updateMany({
          where: {
            id: item.projectId,
            status: "RENDERING",
          },
          data: { status: "FAILED" },
        });

        await tx.newsEdition.updateMany({
          where: {
            videoRenderJobId: item.id,
            status: "QUEUED",
          },
          data: {
            status: "FAILED",
            completedAt: null,
            errorCode: "RETRY_LIMIT_EXCEEDED",
            errorMessage:
              "The render job exhausted its maximum number of attempts.",
            leaseOwner: null,
            leaseExpiresAt: null,
            heartbeatAt: null,
          },
        });
      }
    }

    // Select candidates without relying on unsupported field references.
    const candidates = await tx.videoRenderJob.findMany({
      where: eligibleFilter,
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        projectId: true,
        status: true,
        attemptCount: true,
        maxAttempts: true,
        startedAt: true,
        errorCode: true,
      },
      take: 50,
    });

    for (const candidate of candidates) {
      if (candidate.attemptCount >= candidate.maxAttempts) continue;

      const recoveringExpiredLease = candidate.status !== "QUEUED";
      const alreadyCountedFailure =
        candidate.errorCode === "VIDEO_RENDER_ATTEMPT_FAILED";

      const nextAttemptCount =
        candidate.attemptCount +
        (recoveringExpiredLease && !alreadyCountedFailure ? 1 : 0);

      const exhaustedByRecovery =
        recoveringExpiredLease &&
        nextAttemptCount >= candidate.maxAttempts;

      const claimed = await tx.videoRenderJob.updateMany({
        where: {
          id: candidate.id,
          projectId: candidate.projectId,
          status: candidate.status,
          attemptCount: candidate.attemptCount,
          maxAttempts: candidate.maxAttempts,
          ...(recoveringExpiredLease
            ? { leaseExpiresAt: { lte: now } }
            : {}),
        },
        data: exhaustedByRecovery
          ? {
              attemptCount: nextAttemptCount,
              status: "FAILED",
              leaseOwner: null,
              leaseExpiresAt: null,
              heartbeatAt: null,
              errorCode: "RETRY_LIMIT_EXCEEDED",
              errorMessage:
                "The render job exhausted its maximum number of attempts.",
            }
          : {
              attemptCount: nextAttemptCount,
              status: "CLAIMED",
              leaseOwner: workerId,
              leaseExpiresAt,
              heartbeatAt: now,
              ...(candidate.startedAt ? {} : { startedAt: now }),
              errorCode: null,
              errorMessage: null,
            },
      });

      if (claimed.count !== 1) continue;

      if (exhaustedByRecovery) {
        await tx.videoProject.updateMany({
          where: { id: candidate.projectId, status: "RENDERING" },
          data: { status: "FAILED" },
        });

        await tx.newsEdition.updateMany({
          where: {
            videoRenderJobId: candidate.id,
            status: "QUEUED",
          },
          data: {
            status: "FAILED",
            completedAt: null,
            errorCode: "RETRY_LIMIT_EXCEEDED",
            errorMessage:
              "The render job exhausted its maximum number of attempts.",
            leaseOwner: null,
            leaseExpiresAt: null,
            heartbeatAt: null,
          },
        });

        continue;
      }

      // Another worker may have claimed this candidate.
      if (claimed.count !== 1) continue;

      // Recover interrupted segments while preserving completed checkpoints.
      await tx.videoRenderSegment.updateMany({
        where: {
          renderJobId: candidate.id,
          status: "RENDERING",
        },
        data: {
          status: "PENDING",
          errorMessage:
            "Previous worker lease expired; segment queued for recovery.",
        },
      });

      return tx.videoRenderJob.findUnique({
        where: { id: candidate.id },
        include: {
          project: true,
          segments: {
            orderBy: { sequence: "asc" },
          },
        },
      });
    }

    return null;
  });
}

export async function heartbeatVideoRenderJob({
  jobId,
  workerId,
  leaseSeconds = DEFAULT_LEASE_SECONDS,
  projectId
}) {
  validateLeaseSeconds(leaseSeconds);

  if (!jobId || !workerId) {
    throw new Error("Job ID and worker ID are required for a heartbeat.");
  }

  const now = new Date();

  const result = await prisma.videoRenderJob.updateMany({
    where: {
      id: jobId,
      leaseOwner: workerId,
      status: { in: ACTIVE_STATUSES },
      leaseExpiresAt: { gt: now },
    },
    data: {
      heartbeatAt: now,
      leaseExpiresAt: new Date(
        now.getTime() + leaseSeconds * 1000
      ),
    },
  });

  return result.count === 1;
}

export async function recordVideoRenderJobFailure({
  jobId,
  workerId,
  errorMessage,
  prismaClient = prisma,
}) {
  if (!jobId || !workerId) {
    throw new Error("Job ID and worker ID are required to record a render failure.");
  }

  const result = await prismaClient.videoRenderJob.updateMany({
    where: {
      id: jobId,
      leaseOwner: workerId,
      status: { in: ACTIVE_STATUSES },
      leaseExpiresAt: { gt: new Date() },
    },
    data: {
      attemptCount: { increment: 1 },
      errorCode: "VIDEO_RENDER_ATTEMPT_FAILED",
      errorMessage: errorMessage || "The video render attempt failed.",
    },
  });

  return result.count === 1;
}

export async function releaseVideoRenderJob({
  jobId,
  workerId,
  errorMessage,
}) {
  if (!jobId || !workerId) {
    throw new Error("Job ID and worker ID are required for release.");
  }

  const result = await prisma.videoRenderJob.updateMany({
    where: {
      id: jobId,
      leaseOwner: workerId,
      status: { in: ACTIVE_STATUSES },
    },
    data: {
      status: "QUEUED",
      leaseOwner: null,
      leaseExpiresAt: null,
      heartbeatAt: null,
      errorCode: "WORKER_RELEASED",
      errorMessage: errorMessage || "Worker released the render job.",
    },
  });

  return result.count === 1;
}
