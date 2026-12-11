CREATE TYPE "ContentMediaAttachmentRole" AS ENUM ('VISUAL', 'RECORDED_VOICE', 'ADVERTISEMENT');

CREATE TABLE "ContentMediaAttachment" (
    "id" TEXT NOT NULL,
    "contentId" TEXT NOT NULL,
    "mediaAssetId" TEXT NOT NULL,
    "role" "ContentMediaAttachmentRole" NOT NULL,
    "slot" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "durationFrames" INTEGER,
    "durationSeconds" DOUBLE PRECISION,
    "assetSizeBytes" BIGINT,
    "assetSha256" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ContentMediaAttachment_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ContentMediaAttachment_contentId_mediaAssetId_key"
ON "ContentMediaAttachment"("contentId", "mediaAssetId");

CREATE UNIQUE INDEX "ContentMediaAttachment_contentId_role_slot_key"
ON "ContentMediaAttachment"("contentId", "role", "slot");

CREATE INDEX "ContentMediaAttachment_mediaAssetId_idx"
ON "ContentMediaAttachment"("mediaAssetId");

CREATE INDEX "ContentMediaAttachment_contentId_role_sortOrder_idx"
ON "ContentMediaAttachment"("contentId", "role", "sortOrder");

ALTER TABLE "ContentMediaAttachment"
ADD CONSTRAINT "ContentMediaAttachment_contentId_fkey"
FOREIGN KEY ("contentId") REFERENCES "Content"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ContentMediaAttachment"
ADD CONSTRAINT "ContentMediaAttachment_mediaAssetId_fkey"
FOREIGN KEY ("mediaAssetId") REFERENCES "MediaAsset"("id")
ON DELETE CASCADE ON UPDATE CASCADE;
