-- CreateEnum
CREATE TYPE "NewsEditionApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- AlterTable
ALTER TABLE "NewsEdition" ADD COLUMN     "approvalNote" TEXT,
ADD COLUMN     "approvalStatus" "NewsEditionApprovalStatus" NOT NULL DEFAULT 'PENDING',
ADD COLUMN     "approvedAt" TIMESTAMP(3),
ADD COLUMN     "approvedById" TEXT,
ADD COLUMN     "contentId" TEXT,
ADD COLUMN     "programmeDurationSeconds" INTEGER,
ADD COLUMN     "rejectedAt" TIMESTAMP(3),
ADD COLUMN     "rejectedById" TEXT,
ADD COLUMN     "storySnapshot" JSONB,
ADD COLUMN     "storySnapshotSha256" TEXT,
ADD COLUMN     "videoProjectId" TEXT,
ADD COLUMN     "videoRenderJobId" TEXT;

-- CreateIndex
CREATE INDEX "CommercialCampaign_creativeAssetId_idx" ON "CommercialCampaign"("creativeAssetId");

-- CreateIndex
CREATE UNIQUE INDEX "NewsEdition_contentId_key" ON "NewsEdition"("contentId");

-- CreateIndex
CREATE UNIQUE INDEX "NewsEdition_videoProjectId_key" ON "NewsEdition"("videoProjectId");

-- CreateIndex
CREATE UNIQUE INDEX "NewsEdition_videoRenderJobId_key" ON "NewsEdition"("videoRenderJobId");

-- CreateIndex
CREATE INDEX "NewsEdition_organizationId_workspaceId_approvalStatus_idx" ON "NewsEdition"("organizationId", "workspaceId", "approvalStatus");

-- AddForeignKey
ALTER TABLE "NewsEdition" ADD CONSTRAINT "NewsEdition_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NewsEdition" ADD CONSTRAINT "NewsEdition_rejectedById_fkey" FOREIGN KEY ("rejectedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NewsEdition" ADD CONSTRAINT "NewsEdition_contentId_fkey" FOREIGN KEY ("contentId") REFERENCES "Content"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NewsEdition" ADD CONSTRAINT "NewsEdition_videoProjectId_fkey" FOREIGN KEY ("videoProjectId") REFERENCES "VideoProject"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NewsEdition" ADD CONSTRAINT "NewsEdition_videoRenderJobId_fkey" FOREIGN KEY ("videoRenderJobId") REFERENCES "VideoRenderJob"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NewsEdition" ADD CONSTRAINT "NewsEdition_bulletinMediaAssetId_fkey" FOREIGN KEY ("bulletinMediaAssetId") REFERENCES "MediaAsset"("id") ON DELETE SET NULL ON UPDATE CASCADE;
