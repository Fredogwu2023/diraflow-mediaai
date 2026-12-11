-- CreateEnum
CREATE TYPE "LibraryItemType" AS ENUM ('SCRIPT', 'DOCUMENT', 'IMAGE', 'AUDIO', 'VIDEO', 'RESEARCH', 'OTHER');

-- CreateEnum
CREATE TYPE "LibraryItemStatus" AS ENUM ('ACTIVE', 'ARCHIVED', 'DELETED');

-- CreateEnum
CREATE TYPE "LibraryVersionRole" AS ENUM ('ORIGINAL', 'EXTRACTED', 'PREPARED', 'DERIVATIVE');

-- CreateEnum
CREATE TYPE "DocumentProcessingStatus" AS ENUM ('QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ActorAssetType" AS ENUM ('PORTRAIT', 'VOICE_SAMPLE', 'VIDEO_SAMPLE', 'OTHER');

-- CreateEnum
CREATE TYPE "ActorConsentStatus" AS ENUM ('ACTIVE', 'REVOKED', 'EXPIRED');

-- CreateTable
CREATE TABLE "LibraryItem" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "type" "LibraryItemType" NOT NULL,
    "status" "LibraryItemStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LibraryItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LibraryVersion" (
    "id" TEXT NOT NULL,
    "libraryItemId" TEXT NOT NULL,
    "mediaAssetId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "role" "LibraryVersionRole" NOT NULL,
    "parentVersionId" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LibraryVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentProcessingJob" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "requestedById" TEXT NOT NULL,
    "sourceMediaAssetId" TEXT NOT NULL,
    "outputMediaAssetId" TEXT,
    "operation" TEXT NOT NULL DEFAULT 'EXTRACT_TEXT',
    "status" "DocumentProcessingStatus" NOT NULL DEFAULT 'QUEUED',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 3,
    "leaseOwner" TEXT,
    "leaseExpiresAt" TIMESTAMP(3),
    "heartbeatAt" TIMESTAMP(3),
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentProcessingJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Actor" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "description" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Actor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ActorAsset" (
    "id" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "mediaAssetId" TEXT NOT NULL,
    "type" "ActorAssetType" NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ActorAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ActorConsent" (
    "id" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "evidenceMediaAssetId" TEXT NOT NULL,
    "grantedById" TEXT NOT NULL,
    "status" "ActorConsentStatus" NOT NULL DEFAULT 'ACTIVE',
    "permitsImageUse" BOOLEAN NOT NULL DEFAULT false,
    "permitsRecordedVoice" BOOLEAN NOT NULL DEFAULT false,
    "permitsAiVoiceCloning" BOOLEAN NOT NULL DEFAULT false,
    "permitsCommercialUse" BOOLEAN NOT NULL DEFAULT false,
    "termsVersion" TEXT NOT NULL,
    "permittedUseDescription" TEXT,
    "compensationTerms" TEXT,
    "territory" TEXT,
    "allowedPlatforms" TEXT,
    "signedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ActorConsent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VideoProjectLibraryItem" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "libraryItemId" TEXT NOT NULL,
    "addedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VideoProjectLibraryItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LibraryItem_organizationId_workspaceId_createdAt_idx" ON "LibraryItem"("organizationId", "workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "LibraryItem_createdById_idx" ON "LibraryItem"("createdById");

-- CreateIndex
CREATE INDEX "LibraryItem_type_status_idx" ON "LibraryItem"("type", "status");

-- CreateIndex
CREATE INDEX "LibraryVersion_mediaAssetId_idx" ON "LibraryVersion"("mediaAssetId");

-- CreateIndex
CREATE INDEX "LibraryVersion_createdById_idx" ON "LibraryVersion"("createdById");

-- CreateIndex
CREATE INDEX "LibraryVersion_parentVersionId_idx" ON "LibraryVersion"("parentVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "LibraryVersion_libraryItemId_versionNumber_key" ON "LibraryVersion"("libraryItemId", "versionNumber");

-- CreateIndex
CREATE INDEX "DocumentProcessingJob_status_createdAt_idx" ON "DocumentProcessingJob"("status", "createdAt");

-- CreateIndex
CREATE INDEX "DocumentProcessingJob_leaseExpiresAt_idx" ON "DocumentProcessingJob"("leaseExpiresAt");

-- CreateIndex
CREATE INDEX "DocumentProcessingJob_sourceMediaAssetId_idx" ON "DocumentProcessingJob"("sourceMediaAssetId");

-- CreateIndex
CREATE INDEX "DocumentProcessingJob_organizationId_workspaceId_idx" ON "DocumentProcessingJob"("organizationId", "workspaceId");

-- CreateIndex
CREATE INDEX "Actor_organizationId_workspaceId_idx" ON "Actor"("organizationId", "workspaceId");

-- CreateIndex
CREATE INDEX "Actor_createdById_idx" ON "Actor"("createdById");

-- CreateIndex
CREATE INDEX "Actor_isActive_idx" ON "Actor"("isActive");

-- CreateIndex
CREATE INDEX "ActorAsset_actorId_type_idx" ON "ActorAsset"("actorId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "ActorAsset_actorId_mediaAssetId_key" ON "ActorAsset"("actorId", "mediaAssetId");

-- CreateIndex
CREATE INDEX "ActorConsent_actorId_status_idx" ON "ActorConsent"("actorId", "status");

-- CreateIndex
CREATE INDEX "ActorConsent_evidenceMediaAssetId_idx" ON "ActorConsent"("evidenceMediaAssetId");

-- CreateIndex
CREATE INDEX "ActorConsent_grantedById_idx" ON "ActorConsent"("grantedById");

-- CreateIndex
CREATE INDEX "ActorConsent_expiresAt_idx" ON "ActorConsent"("expiresAt");

-- CreateIndex
CREATE INDEX "VideoProjectLibraryItem_libraryItemId_idx" ON "VideoProjectLibraryItem"("libraryItemId");

-- CreateIndex
CREATE INDEX "VideoProjectLibraryItem_addedById_idx" ON "VideoProjectLibraryItem"("addedById");

-- CreateIndex
CREATE UNIQUE INDEX "VideoProjectLibraryItem_projectId_libraryItemId_key" ON "VideoProjectLibraryItem"("projectId", "libraryItemId");

-- AddForeignKey
ALTER TABLE "LibraryItem" ADD CONSTRAINT "LibraryItem_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LibraryItem" ADD CONSTRAINT "LibraryItem_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LibraryItem" ADD CONSTRAINT "LibraryItem_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LibraryVersion" ADD CONSTRAINT "LibraryVersion_libraryItemId_fkey" FOREIGN KEY ("libraryItemId") REFERENCES "LibraryItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LibraryVersion" ADD CONSTRAINT "LibraryVersion_mediaAssetId_fkey" FOREIGN KEY ("mediaAssetId") REFERENCES "MediaAsset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LibraryVersion" ADD CONSTRAINT "LibraryVersion_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LibraryVersion" ADD CONSTRAINT "LibraryVersion_parentVersionId_fkey" FOREIGN KEY ("parentVersionId") REFERENCES "LibraryVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentProcessingJob" ADD CONSTRAINT "DocumentProcessingJob_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentProcessingJob" ADD CONSTRAINT "DocumentProcessingJob_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentProcessingJob" ADD CONSTRAINT "DocumentProcessingJob_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentProcessingJob" ADD CONSTRAINT "DocumentProcessingJob_sourceMediaAssetId_fkey" FOREIGN KEY ("sourceMediaAssetId") REFERENCES "MediaAsset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentProcessingJob" ADD CONSTRAINT "DocumentProcessingJob_outputMediaAssetId_fkey" FOREIGN KEY ("outputMediaAssetId") REFERENCES "MediaAsset"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Actor" ADD CONSTRAINT "Actor_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Actor" ADD CONSTRAINT "Actor_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Actor" ADD CONSTRAINT "Actor_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActorAsset" ADD CONSTRAINT "ActorAsset_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "Actor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActorAsset" ADD CONSTRAINT "ActorAsset_mediaAssetId_fkey" FOREIGN KEY ("mediaAssetId") REFERENCES "MediaAsset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActorConsent" ADD CONSTRAINT "ActorConsent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "Actor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActorConsent" ADD CONSTRAINT "ActorConsent_evidenceMediaAssetId_fkey" FOREIGN KEY ("evidenceMediaAssetId") REFERENCES "MediaAsset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActorConsent" ADD CONSTRAINT "ActorConsent_grantedById_fkey" FOREIGN KEY ("grantedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoProjectLibraryItem" ADD CONSTRAINT "VideoProjectLibraryItem_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "VideoProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoProjectLibraryItem" ADD CONSTRAINT "VideoProjectLibraryItem_libraryItemId_fkey" FOREIGN KEY ("libraryItemId") REFERENCES "LibraryItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoProjectLibraryItem" ADD CONSTRAINT "VideoProjectLibraryItem_addedById_fkey" FOREIGN KEY ("addedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
