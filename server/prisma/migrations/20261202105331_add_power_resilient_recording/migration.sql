-- CreateEnum
CREATE TYPE "RecordingSessionStatus" AS ENUM ('ACTIVE', 'INTERRUPTED', 'FINALIZING', 'COMPLETED', 'FAILED');

-- CreateTable
CREATE TABLE "RecordingSession" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "config" JSONB,
    "status" "RecordingSessionStatus" NOT NULL DEFAULT 'ACTIVE',
    "maxDurationSeconds" INTEGER NOT NULL DEFAULT 21600,
    "partDurationSeconds" INTEGER NOT NULL DEFAULT 7200,
    "chunkIntervalSeconds" INTEGER NOT NULL DEFAULT 60,
    "currentPartIndex" INTEGER NOT NULL DEFAULT 0,
    "nextSequence" INTEGER NOT NULL DEFAULT 0,
    "totalBytes" BIGINT NOT NULL DEFAULT 0,
    "totalDurationMs" BIGINT NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastChunkAt" TIMESTAMP(3),
    "interruptedAt" TIMESTAMP(3),
    "resumedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecordingSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecordingChunk" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "partIndex" INTEGER NOT NULL,
    "storageKey" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "sha256" TEXT NOT NULL,
    "durationMs" INTEGER,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "verifiedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecordingChunk_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RecordingSession_organizationId_workspaceId_status_idx" ON "RecordingSession"("organizationId", "workspaceId", "status");

-- CreateIndex
CREATE INDEX "RecordingSession_createdById_status_idx" ON "RecordingSession"("createdById", "status");

-- CreateIndex
CREATE UNIQUE INDEX "RecordingChunk_storageKey_key" ON "RecordingChunk"("storageKey");

-- CreateIndex
CREATE INDEX "RecordingChunk_sessionId_partIndex_sequence_idx" ON "RecordingChunk"("sessionId", "partIndex", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "RecordingChunk_sessionId_sequence_key" ON "RecordingChunk"("sessionId", "sequence");

-- AddForeignKey
ALTER TABLE "RecordingSession" ADD CONSTRAINT "RecordingSession_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecordingSession" ADD CONSTRAINT "RecordingSession_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecordingSession" ADD CONSTRAINT "RecordingSession_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecordingChunk" ADD CONSTRAINT "RecordingChunk_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "RecordingSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
