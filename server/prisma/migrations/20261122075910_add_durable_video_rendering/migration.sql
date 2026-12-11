-- CreateEnum
CREATE TYPE "VideoProjectStatus" AS ENUM ('DRAFT', 'READY', 'RENDERING', 'COMPLETED', 'FAILED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "VideoRenderJobStatus" AS ENUM ('QUEUED', 'CLAIMED', 'RENDERING', 'ASSEMBLING', 'UPLOADING', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "VideoRenderSegmentStatus" AS ENUM ('PENDING', 'RENDERING', 'COMPLETED', 'FAILED');

-- CreateTable
CREATE TABLE "VideoProject" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" "VideoProjectStatus" NOT NULL DEFAULT 'DRAFT',
    "config" JSONB NOT NULL,
    "programmeDurationSeconds" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VideoProject_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VideoRenderJob" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "requestedById" TEXT NOT NULL,
    "status" "VideoRenderJobStatus" NOT NULL DEFAULT 'QUEUED',
    "programmeDurationSeconds" INTEGER NOT NULL,
    "commercialDurationSeconds" INTEGER NOT NULL DEFAULT 0,
    "finalDurationSeconds" INTEGER NOT NULL,
    "totalSegments" INTEGER NOT NULL,
    "completedSegments" INTEGER NOT NULL DEFAULT 0,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 3,
    "leaseOwner" TEXT,
    "leaseExpiresAt" TIMESTAMP(3),
    "heartbeatAt" TIMESTAMP(3),
    "outputStorageKey" TEXT,
    "outputSizeBytes" BIGINT,
    "outputSha256" TEXT,
    "outputMediaAssetId" TEXT,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VideoRenderJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VideoRenderSegment" (
    "id" TEXT NOT NULL,
    "renderJobId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "startFrame" INTEGER NOT NULL,
    "endFrame" INTEGER NOT NULL,
    "durationFrames" INTEGER NOT NULL,
    "status" "VideoRenderSegmentStatus" NOT NULL DEFAULT 'PENDING',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "checkpoint" JSONB,
    "outputStorageKey" TEXT,
    "outputSizeBytes" BIGINT,
    "outputSha256" TEXT,
    "errorMessage" TEXT,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VideoRenderSegment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "VideoProject_organizationId_workspaceId_createdAt_idx" ON "VideoProject"("organizationId", "workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "VideoProject_createdById_idx" ON "VideoProject"("createdById");

-- CreateIndex
CREATE INDEX "VideoProject_status_idx" ON "VideoProject"("status");

-- CreateIndex
CREATE UNIQUE INDEX "VideoRenderJob_outputStorageKey_key" ON "VideoRenderJob"("outputStorageKey");

-- CreateIndex
CREATE UNIQUE INDEX "VideoRenderJob_outputMediaAssetId_key" ON "VideoRenderJob"("outputMediaAssetId");

-- CreateIndex
CREATE INDEX "VideoRenderJob_status_createdAt_idx" ON "VideoRenderJob"("status", "createdAt");

-- CreateIndex
CREATE INDEX "VideoRenderJob_leaseExpiresAt_idx" ON "VideoRenderJob"("leaseExpiresAt");

-- CreateIndex
CREATE INDEX "VideoRenderJob_projectId_createdAt_idx" ON "VideoRenderJob"("projectId", "createdAt");

-- CreateIndex
CREATE INDEX "VideoRenderJob_requestedById_idx" ON "VideoRenderJob"("requestedById");

-- CreateIndex
CREATE UNIQUE INDEX "VideoRenderSegment_outputStorageKey_key" ON "VideoRenderSegment"("outputStorageKey");

-- CreateIndex
CREATE INDEX "VideoRenderSegment_renderJobId_status_idx" ON "VideoRenderSegment"("renderJobId", "status");

-- CreateIndex
CREATE INDEX "VideoRenderSegment_status_updatedAt_idx" ON "VideoRenderSegment"("status", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "VideoRenderSegment_renderJobId_sequence_key" ON "VideoRenderSegment"("renderJobId", "sequence");

-- AddForeignKey
ALTER TABLE "VideoProject" ADD CONSTRAINT "VideoProject_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoProject" ADD CONSTRAINT "VideoProject_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoProject" ADD CONSTRAINT "VideoProject_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoRenderJob" ADD CONSTRAINT "VideoRenderJob_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "VideoProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoRenderJob" ADD CONSTRAINT "VideoRenderJob_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoRenderJob" ADD CONSTRAINT "VideoRenderJob_outputMediaAssetId_fkey" FOREIGN KEY ("outputMediaAssetId") REFERENCES "MediaAsset"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoRenderSegment" ADD CONSTRAINT "VideoRenderSegment_renderJobId_fkey" FOREIGN KEY ("renderJobId") REFERENCES "VideoRenderJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;
