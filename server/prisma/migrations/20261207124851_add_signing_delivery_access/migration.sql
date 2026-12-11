-- CreateEnum
CREATE TYPE "DeliveryAccessChallengeStatus" AS ENUM ('PENDING', 'VERIFIED', 'LOCKED', 'EXPIRED', 'CANCELLED');

-- CreateTable
CREATE TABLE "DocumentDeliveryAccessChallenge" (
    "id" TEXT NOT NULL,
    "deliveryId" TEXT NOT NULL,
    "recipientEmail" TEXT NOT NULL,
    "codeDigest" TEXT NOT NULL,
    "status" "DeliveryAccessChallengeStatus" NOT NULL DEFAULT 'PENDING',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "accessTokenHash" TEXT,
    "accessExpiresAt" TIMESTAMP(3),
    "downloadedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentDeliveryAccessChallenge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentDeliveryAccessEvent" (
    "id" TEXT NOT NULL,
    "deliveryId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "metadata" JSONB,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentDeliveryAccessEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DocumentDeliveryAccessChallenge_accessTokenHash_key" ON "DocumentDeliveryAccessChallenge"("accessTokenHash");

-- CreateIndex
CREATE INDEX "DocumentDeliveryAccessChallenge_deliveryId_createdAt_idx" ON "DocumentDeliveryAccessChallenge"("deliveryId", "createdAt");

-- CreateIndex
CREATE INDEX "DocumentDeliveryAccessChallenge_recipientEmail_createdAt_idx" ON "DocumentDeliveryAccessChallenge"("recipientEmail", "createdAt");

-- CreateIndex
CREATE INDEX "DocumentDeliveryAccessChallenge_status_expiresAt_idx" ON "DocumentDeliveryAccessChallenge"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "DocumentDeliveryAccessChallenge_accessExpiresAt_downloadedA_idx" ON "DocumentDeliveryAccessChallenge"("accessExpiresAt", "downloadedAt");

-- CreateIndex
CREATE INDEX "DocumentDeliveryAccessEvent_deliveryId_createdAt_idx" ON "DocumentDeliveryAccessEvent"("deliveryId", "createdAt");

-- CreateIndex
CREATE INDEX "DocumentDeliveryAccessEvent_eventType_createdAt_idx" ON "DocumentDeliveryAccessEvent"("eventType", "createdAt");

-- AddForeignKey
ALTER TABLE "DocumentDeliveryAccessChallenge" ADD CONSTRAINT "DocumentDeliveryAccessChallenge_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "DocumentDelivery"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentDeliveryAccessEvent" ADD CONSTRAINT "DocumentDeliveryAccessEvent_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "DocumentDelivery"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
