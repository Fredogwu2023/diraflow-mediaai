ALTER TABLE "NewsSource"
  ADD COLUMN "pollingEnabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "pollIntervalSeconds" INTEGER NOT NULL DEFAULT 900,
  ADD COLUMN "lastPolledAt" TIMESTAMP(3),
  ADD COLUMN "nextPollAt" TIMESTAMP(3),
  ADD COLUMN "lastPollError" TEXT;

ALTER TABLE "NewsEdition"
  ADD COLUMN "leaseOwner" TEXT,
  ADD COLUMN "leaseExpiresAt" TIMESTAMP(3),
  ADD COLUMN "heartbeatAt" TIMESTAMP(3),
  ADD COLUMN "bulletinScript" TEXT;

CREATE INDEX "NewsSource_organizationId_workspaceId_pollingEnabled_nextPollAt_idx"
  ON "NewsSource"("organizationId", "workspaceId", "pollingEnabled", "nextPollAt");
CREATE INDEX "NewsEdition_status_scheduledAt_idx"
  ON "NewsEdition"("status", "scheduledAt");
CREATE INDEX "NewsEdition_leaseExpiresAt_idx"
  ON "NewsEdition"("leaseExpiresAt");

ALTER TABLE "ActorConsent"
  ADD COLUMN "signerName" TEXT,
  ADD COLUMN "signerIdentityRef" TEXT,
  ADD COLUMN "signatureVerified" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "signatureVerifiedAt" TIMESTAMP(3);

CREATE TYPE "CommercialApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'REVOKED', 'EXPIRED');

CREATE TABLE "CommercialCampaign" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "advertiserName" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "creativeAssetId" TEXT NOT NULL,
  "status" "CommercialApprovalStatus" NOT NULL DEFAULT 'PENDING',
  "startsAt" TIMESTAMP(3) NOT NULL,
  "endsAt" TIMESTAMP(3) NOT NULL,
  "approvedAt" TIMESTAMP(3),
  "approvedById" TEXT,
  "revenue" DECIMAL(18,2),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CommercialCampaign_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CommercialPlacement" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "campaignId" TEXT NOT NULL,
  "editionId" TEXT NOT NULL,
  "position" INTEGER NOT NULL DEFAULT 1,
  "scheduledDurationSeconds" DOUBLE PRECISION NOT NULL,
  "actualPlaybackSeconds" DOUBLE PRECISION,
  "deliveryConfirmed" BOOLEAN NOT NULL DEFAULT false,
  "deliveredAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CommercialPlacement_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "CommercialPlacement"
  ADD CONSTRAINT "CommercialPlacement_campaignId_fkey"
  FOREIGN KEY ("campaignId") REFERENCES "CommercialCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE UNIQUE INDEX "CommercialPlacement_editionId_campaignId_position_key"
  ON "CommercialPlacement"("editionId", "campaignId", "position");
CREATE INDEX "CommercialPlacement_organizationId_workspaceId_campaignId_idx"
  ON "CommercialPlacement"("organizationId", "workspaceId", "campaignId");
CREATE INDEX "CommercialCampaign_organizationId_workspaceId_status_startsAt_endsAt_idx"
  ON "CommercialCampaign"("organizationId", "workspaceId", "status", "startsAt", "endsAt");
