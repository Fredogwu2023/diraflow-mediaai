CREATE TYPE "NewsSourceType" AS ENUM ('INTERNATIONAL', 'NATIONAL', 'AFRICAN', 'REGIONAL', 'OFFICIAL');
CREATE TYPE "NewsStoryStatus" AS ENUM ('DISCOVERED', 'VERIFYING', 'VERIFIED', 'NEEDS_REVIEW', 'REJECTED', 'APPROVED', 'HELD');
CREATE TYPE "NewsEditionStatus" AS ENUM ('SCHEDULED', 'QUEUED', 'PROCESSING', 'COMPLETED', 'HELD', 'FAILED', 'CANCELLED');
CREATE TYPE "NewsAgentRole" AS ENUM ('DISPATCHER', 'NEWS_INTELLIGENCE', 'NEWS_VERIFICATION', 'EDITORIAL_BULLETIN', 'COMMERCIAL_ADVERTISING', 'PUBLISHING_AUDIENCE');

CREATE TABLE "NewsSource" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "sourceUrl" TEXT NOT NULL,
  "feedUrl" TEXT,
  "sourceType" "NewsSourceType" NOT NULL DEFAULT 'INTERNATIONAL',
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "NewsSource_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "NewsStory" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "sourceId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "summary" TEXT,
  "sourceUrl" TEXT NOT NULL,
  "subject" TEXT,
  "geography" TEXT,
  "importance" INTEGER NOT NULL DEFAULT 0,
  "isBreaking" BOOLEAN NOT NULL DEFAULT false,
  "status" "NewsStoryStatus" NOT NULL DEFAULT 'DISCOVERED',
  "dedupeKey" TEXT NOT NULL,
  "originalPublishedAt" TIMESTAMP(3),
  "updatedAtSource" TIMESTAMP(3),
  "ingestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "verificationEvidence" JSONB,
  "confidence" INTEGER,
  "approvedAt" TIMESTAMP(3),
  "approvedById" TEXT,
  CONSTRAINT "NewsStory_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "NewsVerificationAudit" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "storyId" TEXT NOT NULL,
  "actorId" TEXT,
  "fromStatus" "NewsStoryStatus" NOT NULL,
  "toStatus" "NewsStoryStatus" NOT NULL,
  "evidence" JSONB,
  "confidence" INTEGER,
  "note" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "NewsVerificationAudit_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "NewsEdition" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "editionNumber" INTEGER NOT NULL,
  "scheduledIdentity" TEXT NOT NULL,
  "scheduledAt" TIMESTAMP(3) NOT NULL,
  "timezone" TEXT NOT NULL DEFAULT 'Africa/Lagos',
  "actualStartAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "status" "NewsEditionStatus" NOT NULL DEFAULT 'SCHEDULED',
  "heldReason" TEXT,
  "actualNewsDurationSeconds" DOUBLE PRECISION,
  "actualCommercialDurationSeconds" DOUBLE PRECISION,
  "finalRenderedDurationSeconds" DOUBLE PRECISION,
  "bulletinMediaAssetId" TEXT,
  "errorCode" TEXT,
  "errorMessage" TEXT,
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 3,
  "nextAttemptAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "NewsEdition_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "NewsroomAgent" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT,
  "workspaceId" TEXT,
  "name" TEXT NOT NULL,
  "role" "NewsAgentRole" NOT NULL,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "NewsroomAgent_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "NewsAgentAction" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "agentName" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "resourceType" TEXT NOT NULL,
  "resourceId" TEXT,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "NewsAgentAction_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "StudioMediaPreference" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "mediaAssetId" TEXT,
  "externalUrl" TEXT,
  "title" TEXT,
  "isFavourite" BOOLEAN NOT NULL DEFAULT false,
  "lastViewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "viewCount" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "StudioMediaPreference_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "NewsStory"
  ADD CONSTRAINT "NewsStory_sourceId_fkey"
  FOREIGN KEY ("sourceId") REFERENCES "NewsSource"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "NewsVerificationAudit"
  ADD CONSTRAINT "NewsVerificationAudit_storyId_fkey"
  FOREIGN KEY ("storyId") REFERENCES "NewsStory"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE UNIQUE INDEX "NewsSource_organizationId_workspaceId_sourceUrl_key"
  ON "NewsSource"("organizationId", "workspaceId", "sourceUrl");
CREATE INDEX "NewsSource_organizationId_workspaceId_isActive_idx"
  ON "NewsSource"("organizationId", "workspaceId", "isActive");
CREATE UNIQUE INDEX "NewsStory_organizationId_workspaceId_dedupeKey_key"
  ON "NewsStory"("organizationId", "workspaceId", "dedupeKey");
CREATE INDEX "NewsStory_organizationId_workspaceId_status_ingestedAt_idx"
  ON "NewsStory"("organizationId", "workspaceId", "status", "ingestedAt");
CREATE INDEX "NewsStory_organizationId_workspaceId_isBreaking_importance_idx"
  ON "NewsStory"("organizationId", "workspaceId", "isBreaking", "importance");
CREATE INDEX "NewsVerificationAudit_organizationId_workspaceId_storyId_createdAt_idx"
  ON "NewsVerificationAudit"("organizationId", "workspaceId", "storyId", "createdAt");
CREATE UNIQUE INDEX "NewsEdition_organizationId_workspaceId_scheduledIdentity_key"
  ON "NewsEdition"("organizationId", "workspaceId", "scheduledIdentity");
CREATE INDEX "NewsEdition_organizationId_workspaceId_status_scheduledAt_idx"
  ON "NewsEdition"("organizationId", "workspaceId", "status", "scheduledAt");
CREATE INDEX "NewsEdition_scheduledAt_idx" ON "NewsEdition"("scheduledAt");
CREATE UNIQUE INDEX "NewsroomAgent_organizationId_workspaceId_name_key"
  ON "NewsroomAgent"("organizationId", "workspaceId", "name");
CREATE INDEX "NewsroomAgent_organizationId_workspaceId_role_isActive_idx"
  ON "NewsroomAgent"("organizationId", "workspaceId", "role", "isActive");
CREATE INDEX "NewsAgentAction_organizationId_workspaceId_createdAt_idx"
  ON "NewsAgentAction"("organizationId", "workspaceId", "createdAt");
CREATE INDEX "NewsAgentAction_organizationId_workspaceId_agentName_createdAt_idx"
  ON "NewsAgentAction"("organizationId", "workspaceId", "agentName", "createdAt");
CREATE UNIQUE INDEX "StudioMediaPreference_organizationId_workspaceId_userId_mediaAssetId_key"
  ON "StudioMediaPreference"("organizationId", "workspaceId", "userId", "mediaAssetId");
CREATE INDEX "StudioMediaPreference_organizationId_workspaceId_userId_lastViewedAt_idx"
  ON "StudioMediaPreference"("organizationId", "workspaceId", "userId", "lastViewedAt");
CREATE INDEX "StudioMediaPreference_organizationId_workspaceId_userId_isFavourite_idx"
  ON "StudioMediaPreference"("organizationId", "workspaceId", "userId", "isFavourite");

ALTER TABLE "ActorConsent" ADD COLUMN "actorAssetId" TEXT;
CREATE INDEX "ActorConsent_actorAssetId_idx" ON "ActorConsent"("actorAssetId");
ALTER TABLE "ActorConsent"
  ADD CONSTRAINT "ActorConsent_actorAssetId_fkey"
  FOREIGN KEY ("actorAssetId") REFERENCES "ActorAsset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "ActorConsentAudit" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "consentId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "userId" TEXT,
  "action" TEXT NOT NULL,
  "fromStatus" "ActorConsentStatus",
  "toStatus" "ActorConsentStatus",
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ActorConsentAudit_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "ActorConsentAudit"
  ADD CONSTRAINT "ActorConsentAudit_consentId_fkey"
  FOREIGN KEY ("consentId") REFERENCES "ActorConsent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "ActorConsentAudit_organizationId_workspaceId_consentId_createdAt_idx"
  ON "ActorConsentAudit"("organizationId", "workspaceId", "consentId", "createdAt");
CREATE INDEX "ActorConsentAudit_organizationId_workspaceId_actorId_createdAt_idx"
  ON "ActorConsentAudit"("organizationId", "workspaceId", "actorId", "createdAt");


