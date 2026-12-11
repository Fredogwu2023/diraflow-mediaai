/*
  Warnings:

  - A unique constraint covering the columns `[accessLinkTokenHash]` on the table `DocumentDelivery` will be added. If there are existing duplicate values, this will fail.

*/
-- AlterTable
ALTER TABLE "DocumentDelivery" ADD COLUMN     "accessLinkExpiresAt" TIMESTAMP(3),
ADD COLUMN     "accessLinkTokenHash" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "DocumentDelivery_accessLinkTokenHash_key" ON "DocumentDelivery"("accessLinkTokenHash");
