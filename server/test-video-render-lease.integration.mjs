import "dotenv/config";
import assert from "node:assert/strict";

const original = process.env.DATABASE_URL;
if (!original) throw new Error("DATABASE_URL is missing.");

const url = new URL(original);
url.pathname = "/diraflow_mediaai_concurrency_test";
process.env.DATABASE_URL = url.toString();

const { prisma } = await import("./src/lib/prisma.js");
const {
  claimNextVideoRenderJob,
  recordVideoRenderJobFailure,
} = await import("./src/services/video-render-lease.service.js");

let verifiedTestDatabase = false;
let organizationId = null;
let userId = null;
let workspaceId = null;

const projectIds = [];
const jobIds = [];

async function createProject(runId, title) {
  const project = await prisma.videoProject.create({
    data: {
      organizationId,
      workspaceId,
      createdById: userId,
      title: `${title} ${runId}`,
      status: "RENDERING",
      config: {},
      programmeDurationSeconds: 120,
    },
  });

  projectIds.push(project.id);
  return project;
}

async function createJob(projectId, overrides = {}) {
  const job = await prisma.videoRenderJob.create({
    data: {
      projectId,
      requestedById: userId,
      status: "QUEUED",
      programmeDurationSeconds: 120,
      commercialDurationSeconds: 0,
      finalDurationSeconds: 120,
      totalSegments: 2,
      completedSegments: 0,
      attemptCount: 0,
      maxAttempts: 3,
      ...overrides,
    },
  });

  jobIds.push(job.id);
  return job;
}

try {
  const dbRows = await prisma.$queryRaw`
    SELECT current_database() AS name
  `;
  const database = dbRows[0]?.name;

  if (database !== "diraflow_mediaai_concurrency_test") {
    throw new Error(
      `Safety stop: connected to ${database}. No test fixtures created.`
    );
  }

  verifiedTestDatabase = true;

  const runId = `${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 9)}`;

  const now = new Date();
  const expiredAt = new Date(now.getTime() - 60_000);

  const organization = await prisma.organization.create({
    data: {
      name: `Video Lease Test ${runId}`,
      slug: `video-lease-${runId}`,
    },
  });
  organizationId = organization.id;

  const user = await prisma.user.create({
    data: {
      email: `video-lease-${runId}@example.invalid`,
      passwordHash: "test-only-not-a-real-password-hash",
      firstName: "Video",
      lastName: "Lease Test",
    },
  });
  userId = user.id;

  const workspace = await prisma.workspace.create({
    data: {
      organizationId,
      name: `Video Lease Workspace ${runId}`,
      slug: `video-lease-${runId}`,
    },
  });
  workspaceId = workspace.id;

  // Test 1: Two workers compete for the same queued job.
  const project = await createProject(runId, "Concurrent Claim");
  const job = await createJob(project.id);

  await prisma.videoRenderSegment.createMany({
    data: [
      {
        renderJobId: job.id,
        sequence: 1,
        startFrame: 0,
        endFrame: 1799,
        durationFrames: 1800,
        status: "PENDING",
      },
      {
        renderJobId: job.id,
        sequence: 2,
        startFrame: 1800,
        endFrame: 3599,
        durationFrames: 1800,
        status: "PENDING",
      },
    ],
  });

  const competingClaims = await Promise.all([
    claimNextVideoRenderJob({ workerId: `worker-a-${runId}`, projectId: project.id }),
    claimNextVideoRenderJob({ workerId: `worker-b-${runId}`, projectId: project.id }),
  ]);

  const winners = competingClaims.filter(Boolean);

  assert.equal(
    winners.length,
    1,
    "Exactly one competing worker must claim the job."
  );
  assert.equal(winners[0].id, job.id);

  const claimedRow = await prisma.videoRenderJob.findUnique({
    where: { id: job.id },
    select: {
      status: true,
      attemptCount: true,
      leaseOwner: true,
      leaseExpiresAt: true,
    },
  });

  assert.equal(claimedRow.status, "CLAIMED");
  assert.equal(claimedRow.attemptCount, 0);
  assert.ok(claimedRow.leaseOwner);
  assert.ok(claimedRow.leaseExpiresAt > new Date());

  // Test 2: An expired lease can be reclaimed without losing checkpoints.
  const segments = await prisma.videoRenderSegment.findMany({
    where: { renderJobId: job.id },
    orderBy: { sequence: "asc" },
  });

  await prisma.videoRenderSegment.update({
    where: { id: segments[0].id },
    data: { status: "RENDERING" },
  });

  await prisma.videoRenderSegment.update({
    where: { id: segments[1].id },
    data: {
      status: "COMPLETED",
      completedAt: now,
    },
  });

  await prisma.videoRenderJob.update({
    where: { id: job.id },
    data: { leaseExpiresAt: expiredAt },
  });

  const recovered = await claimNextVideoRenderJob({
    workerId: `worker-recovery-${runId}`,
    projectId: project.id,
  });

  assert.ok(recovered);
  assert.equal(recovered.id, job.id);
  assert.equal(recovered.attemptCount, 1);

  const recoveredSegments = await prisma.videoRenderSegment.findMany({
    where: { renderJobId: job.id },
    orderBy: { sequence: "asc" },
  });

  assert.equal(recoveredSegments[0].status, "PENDING");
  assert.equal(recoveredSegments[1].status, "COMPLETED");

  const recoveredJob = await prisma.videoRenderJob.findUnique({
    where: { id: job.id },
    select: { leaseOwner: true, attemptCount: true, status: true },
  });

  assert.equal(recoveredJob.status, "CLAIMED");
  assert.equal(recoveredJob.attemptCount, 1);
  assert.equal(recoveredJob.leaseOwner, `worker-recovery-${runId}`);

  // Test 3: A previously recorded failure is not counted twice on recovery.
  const recordedFailureProject = await createProject(runId, "Recorded Failure");
  const recordedFailureJob = await createJob(recordedFailureProject.id);
  const recordedFailureWorker = `worker-failed-${runId}`;

  const firstFailureClaim = await claimNextVideoRenderJob({
    workerId: recordedFailureWorker,
    projectId: recordedFailureProject.id,
  });

  assert.ok(firstFailureClaim);

  await recordVideoRenderJobFailure({
    jobId: recordedFailureJob.id,
    workerId: recordedFailureWorker,
    errorMessage: "Test-only simulated render failure.",
  });

  await prisma.videoRenderJob.update({
    where: { id: recordedFailureJob.id },
    data: { leaseExpiresAt: expiredAt },
  });

  const recoveredRecordedFailure = await claimNextVideoRenderJob({
    workerId: `worker-after-failure-${runId}`,
    projectId: recordedFailureProject.id,
  });

  assert.ok(recoveredRecordedFailure);
  assert.equal(recoveredRecordedFailure.attemptCount, 1);

  const recordedFailureRow = await prisma.videoRenderJob.findUnique({
    where: { id: recordedFailureJob.id },
    select: { attemptCount: true, status: true },
  });

  assert.equal(recordedFailureRow.attemptCount, 1);
  assert.equal(recordedFailureRow.status, "CLAIMED");

  // Test 4: An unrecorded interruption reaching the retry limit fails recovery.
  const recoveryLimitProject = await createProject(runId, "Recovery Limit");
  const recoveryLimitJob = await createJob(recoveryLimitProject.id, {
    status: "CLAIMED",
    attemptCount: 2,
    maxAttempts: 3,
    leaseOwner: `dead-recovery-worker-${runId}`,
    leaseExpiresAt: expiredAt,
    heartbeatAt: expiredAt,
    startedAt: expiredAt,
  });

  const recoveryLimitClaim = await claimNextVideoRenderJob({
    workerId: `worker-recovery-limit-${runId}`,
    projectId: recoveryLimitProject.id,
  });

  assert.equal(recoveryLimitClaim, null);

  const recoveryLimitRow = await prisma.videoRenderJob.findUnique({
    where: { id: recoveryLimitJob.id },
    select: {
      status: true,
      attemptCount: true,
      leaseOwner: true,
      leaseExpiresAt: true,
      heartbeatAt: true,
      errorCode: true,
    },
  });

  assert.equal(recoveryLimitRow.status, "FAILED");
  assert.equal(recoveryLimitRow.attemptCount, 3);
  assert.equal(recoveryLimitRow.leaseOwner, null);
  assert.equal(recoveryLimitRow.leaseExpiresAt, null);
  assert.equal(recoveryLimitRow.heartbeatAt, null);
  assert.equal(recoveryLimitRow.errorCode, "RETRY_LIMIT_EXCEEDED");

  const recoveryLimitProjectRow = await prisma.videoProject.findUnique({
    where: { id: recoveryLimitProject.id },
    select: { status: true },
  });

  assert.equal(recoveryLimitProjectRow.status, "FAILED");

  // Test 5: An expired job already at its retry limit becomes FAILED.
  const exhaustedProject = await createProject(runId, "Retry Limit");
  const exhaustedJob = await createJob(exhaustedProject.id, {
    status: "CLAIMED",
    attemptCount: 3,
    maxAttempts: 3,
    leaseOwner: `dead-worker-${runId}`,
    leaseExpiresAt: expiredAt,
    heartbeatAt: expiredAt,
    startedAt: expiredAt,
  });

  const nextClaim = await claimNextVideoRenderJob({
    workerId: `worker-exhaustion-${runId}`,
    projectId: exhaustedProject.id,
  });

  assert.equal(nextClaim, null);

  const failedJob = await prisma.videoRenderJob.findUnique({
    where: { id: exhaustedJob.id },
    select: {
      status: true,
      leaseOwner: true,
      leaseExpiresAt: true,
      heartbeatAt: true,
      errorCode: true,
    },
  });

  assert.equal(failedJob.status, "FAILED");
  assert.equal(failedJob.leaseOwner, null);
  assert.equal(failedJob.leaseExpiresAt, null);
  assert.equal(failedJob.heartbeatAt, null);
  assert.equal(failedJob.errorCode, "RETRY_LIMIT_EXCEEDED");

  const failedProject = await prisma.videoProject.findUnique({
    where: { id: exhaustedProject.id },
    select: { status: true },
  });

  assert.equal(failedProject.status, "FAILED");

  console.log(JSON.stringify({
    test: "video_render_lease_integration",
    database,
    checks: {
      concurrentClaimHasExactlyOneWinner: true,
      attemptCountIncrementedOnce: true,
      expiredLeaseReclaimed: true,
      interruptedSegmentReset: true,
      completedCheckpointPreserved: true,
      retryLimitMarksJobFailed: true,
      exhaustedJobClearsLease: true,
      exhaustedProjectMarkedFailed: true,
    },
    passed: true,
  }, null, 2));
} finally {
  if (verifiedTestDatabase) {
    if (organizationId) {
      await prisma.organization.deleteMany({
        where: { id: organizationId },
      });
    }

    if (workspaceId) {
      await prisma.workspace.deleteMany({
        where: { id: workspaceId },
      });
    }

    if (userId) {
      await prisma.user.deleteMany({
        where: { id: userId },
      });
    }

    // Confirm that this test's fixtures were removed.
    const remainingJobs = jobIds.length
      ? await prisma.videoRenderJob.count({
          where: { id: { in: jobIds } },
        })
      : 0;

    const remainingProjects = projectIds.length
      ? await prisma.videoProject.count({
          where: { id: { in: projectIds } },
        })
      : 0;

    assert.equal(remainingJobs, 0, "Video test jobs were not fully removed.");
    assert.equal(
      remainingProjects,
      0,
      "Video test projects were not fully removed."
    );

    console.log("PASS: video lease test fixtures cleaned up.");
  }

  await prisma.$disconnect();
}
