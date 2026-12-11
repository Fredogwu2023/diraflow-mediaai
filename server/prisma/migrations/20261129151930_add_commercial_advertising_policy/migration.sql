/*
  Warnings:

  - Added the required column `advertisingPurpose` to the `CommercialCampaign` table without a default value. This is not possible if the table is not empty.

*/
-- CreateEnum
CREATE TYPE "CommercialAdvertisingCategory" AS ENUM ('GENERAL_COMMERCIAL', 'NIGERIAN_NATIONAL_POLITICAL', 'RELIGIOUS_CAMPAIGN', 'OTHER');

-- CreateEnum
CREATE TYPE "CommercialPolicyStatus" AS ENUM ('PENDING', 'APPROVED', 'BLOCKED');

-- AlterTable
ALTER TABLE "CommercialCampaign" ADD COLUMN     "advertDescription" TEXT,
ADD COLUMN     "advertisingCategory" "CommercialAdvertisingCategory" NOT NULL DEFAULT 'OTHER',
ADD COLUMN     "advertisingPurpose" TEXT NOT NULL,
ADD COLUMN     "policyReason" TEXT,
ADD COLUMN     "policyReviewedAt" TIMESTAMP(3),
ADD COLUMN     "policyReviewedById" TEXT,
ADD COLUMN     "policyStatus" "CommercialPolicyStatus" NOT NULL DEFAULT 'PENDING';
