-- CreateEnum
CREATE TYPE "OrganizationEmailProvider" AS ENUM ('GMAIL', 'OUTLOOK', 'HOTMAIL', 'MSN', 'YAHOO', 'CUSTOM_SMTP');

-- CreateEnum
CREATE TYPE "OrganizationEmailAccountStatus" AS ENUM ('PENDING_VERIFICATION', 'ACTIVE', 'SUSPENDED', 'DISCONNECTED');

-- CreateEnum
CREATE TYPE "OrganizationEmailAuthMethod" AS ENUM ('OAUTH2', 'APP_PASSWORD', 'SMTP_CREDENTIALS');

-- CreateEnum
CREATE TYPE "SigningEnvelopeStatus" AS ENUM ('DRAFT', 'AWAITING_SIGNATURES', 'SIGNED', 'REJECTED', 'DISTRIBUTION_PENDING', 'DISTRIBUTED', 'EFILING_PENDING', 'FILED', 'CLOSED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "SigningParticipantStatus" AS ENUM ('PENDING', 'INVITED', 'AWAITING_SIGNATURE', 'IDENTITY_VERIFIED', 'SIGNED', 'CLOSED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "IdentityChallengeStatus" AS ENUM ('PENDING', 'VERIFIED', 'EXPIRED', 'LOCKED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "DocumentDeliveryStatus" AS ENUM ('QUEUED', 'SENDING', 'SENT', 'DELIVERED', 'FAILED', 'BOUNCED');

-- CreateEnum
CREATE TYPE "DocumentDeliveryPurpose" AS ENUM ('SIGNING_INVITATION', 'FINAL_DISTRIBUTION', 'REJECTION_RETURN');

-- CreateEnum
CREATE TYPE "FilingRecordStatus" AS ENUM ('PENDING', 'IN_PROGRESS', 'FILED', 'FAILED');

-- CreateEnum
CREATE TYPE "ActorSigningDelegationStatus" AS ENUM ('ACTIVE', 'REVOKED', 'EXPIRED');

-- AlterTable
ALTER TABLE "Actor" ADD COLUMN     "responsibleManagerId" TEXT;

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "businessOwnerUserId" TEXT;

-- CreateTable
CREATE TABLE "OrganizationEmailAccount" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "createdById" TEXT,
    "provider" "OrganizationEmailProvider" NOT NULL,
    "authMethod" "OrganizationEmailAuthMethod" NOT NULL,
    "status" "OrganizationEmailAccountStatus" NOT NULL DEFAULT 'PENDING_VERIFICATION',
    "senderName" TEXT NOT NULL,
    "senderEmail" TEXT NOT NULL,
    "smtpHost" TEXT,
    "smtpPort" INTEGER,
    "useTls" BOOLEAN NOT NULL DEFAULT true,
    "username" TEXT,
    "encryptedCredentials" TEXT,
    "oauthTokenExpiresAt" TIMESTAMP(3),
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "lastTestedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OrganizationEmailAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SigningEnvelope" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "workspaceId" TEXT,
    "actorId" TEXT,
    "senderId" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "externalReference" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" "SigningEnvelopeStatus" NOT NULL DEFAULT 'DRAFT',
    "documentFilename" TEXT NOT NULL,
    "documentMimeType" TEXT NOT NULL,
    "documentSizeBytes" BIGINT NOT NULL,
    "documentStorageKey" TEXT NOT NULL,
    "documentSha256" TEXT NOT NULL,
    "finalStorageKey" TEXT,
    "finalSha256" TEXT,
    "finalisedAt" TIMESTAMP(3),
    "rejectedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SigningEnvelope_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SigningParticipant" (
    "id" TEXT NOT NULL,
    "envelopeId" TEXT NOT NULL,
    "userId" TEXT,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "signingOrder" INTEGER NOT NULL,
    "status" "SigningParticipantStatus" NOT NULL DEFAULT 'PENDING',
    "invitedAt" TIMESTAMP(3),
    "identityVerifiedAt" TIMESTAMP(3),
    "signedAt" TIMESTAMP(3),
    "rejectedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SigningParticipant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityChallenge" (
    "id" TEXT NOT NULL,
    "participantId" TEXT NOT NULL,
    "challengeHash" TEXT NOT NULL,
    "status" "IdentityChallengeStatus" NOT NULL DEFAULT 'PENDING',
    "verificationMethod" TEXT NOT NULL DEFAULT 'EMAIL_OTP',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdentityChallenge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SignatureEvent" (
    "id" TEXT NOT NULL,
    "envelopeId" TEXT NOT NULL,
    "participantId" TEXT NOT NULL,
    "identityChallengeId" TEXT NOT NULL,
    "documentSha256" TEXT NOT NULL,
    "signerName" TEXT NOT NULL,
    "signingIntent" TEXT NOT NULL,
    "verificationMethod" TEXT NOT NULL DEFAULT 'EMAIL_OTP',
    "signedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "evidenceMetadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SignatureEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SigningWorkflowEvent" (
    "id" TEXT NOT NULL,
    "envelopeId" TEXT NOT NULL,
    "actorId" TEXT,
    "eventType" TEXT NOT NULL,
    "fromStatus" TEXT,
    "toStatus" TEXT,
    "reason" TEXT,
    "metadata" JSONB,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SigningWorkflowEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentDelivery" (
    "id" TEXT NOT NULL,
    "envelopeId" TEXT NOT NULL,
    "purpose" "DocumentDeliveryPurpose" NOT NULL DEFAULT 'FINAL_DISTRIBUTION',
    "recipientParticipantId" TEXT,
    "recipientName" TEXT,
    "recipientEmail" TEXT NOT NULL,
    "providerMessageId" TEXT,
    "failedAt" TIMESTAMP(3),
    "bouncedAt" TIMESTAMP(3),
    "status" "DocumentDeliveryStatus" NOT NULL DEFAULT 'QUEUED',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "queuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "nextAttemptAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FilingRecord" (
    "id" TEXT NOT NULL,
    "envelopeId" TEXT NOT NULL,
    "filedById" TEXT,
    "status" "FilingRecordStatus" NOT NULL DEFAULT 'PENDING',
    "filingReference" TEXT,
    "filingDestination" TEXT,
    "evidenceStorageKey" TEXT,
    "evidenceSha256" TEXT,
    "notes" TEXT,
    "submittedAt" TIMESTAMP(3),
    "filedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FilingRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ActorSigningDelegation" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "signerUserId" TEXT NOT NULL,
    "grantedByUserId" TEXT NOT NULL,
    "revokedByUserId" TEXT,
    "status" "ActorSigningDelegationStatus" NOT NULL DEFAULT 'ACTIVE',
    "effectiveFrom" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "reason" TEXT NOT NULL,
    "revocationReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ActorSigningDelegation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OrganizationEmailAccount_organizationId_status_idx" ON "OrganizationEmailAccount"("organizationId", "status");

-- CreateIndex
CREATE INDEX "OrganizationEmailAccount_createdById_idx" ON "OrganizationEmailAccount"("createdById");

-- CreateIndex
CREATE UNIQUE INDEX "OrganizationEmailAccount_organizationId_senderEmail_key" ON "OrganizationEmailAccount"("organizationId", "senderEmail");

-- CreateIndex
CREATE UNIQUE INDEX "SigningEnvelope_documentStorageKey_key" ON "SigningEnvelope"("documentStorageKey");

-- CreateIndex
CREATE UNIQUE INDEX "SigningEnvelope_finalStorageKey_key" ON "SigningEnvelope"("finalStorageKey");

-- CreateIndex
CREATE INDEX "SigningEnvelope_organizationId_status_createdAt_idx" ON "SigningEnvelope"("organizationId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "SigningEnvelope_workspaceId_idx" ON "SigningEnvelope"("workspaceId");

-- CreateIndex
CREATE INDEX "SigningEnvelope_actorId_idx" ON "SigningEnvelope"("actorId");

-- CreateIndex
CREATE INDEX "SigningEnvelope_senderId_createdAt_idx" ON "SigningEnvelope"("senderId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SigningEnvelope_organizationId_reference_key" ON "SigningEnvelope"("organizationId", "reference");

-- CreateIndex
CREATE UNIQUE INDEX "SigningEnvelope_organizationId_externalReference_key" ON "SigningEnvelope"("organizationId", "externalReference");

-- CreateIndex
CREATE INDEX "SigningParticipant_envelopeId_status_signingOrder_idx" ON "SigningParticipant"("envelopeId", "status", "signingOrder");

-- CreateIndex
CREATE INDEX "SigningParticipant_userId_idx" ON "SigningParticipant"("userId");

-- CreateIndex
CREATE INDEX "SigningParticipant_email_idx" ON "SigningParticipant"("email");

-- CreateIndex
CREATE UNIQUE INDEX "SigningParticipant_envelopeId_signingOrder_key" ON "SigningParticipant"("envelopeId", "signingOrder");

-- CreateIndex
CREATE UNIQUE INDEX "IdentityChallenge_challengeHash_key" ON "IdentityChallenge"("challengeHash");

-- CreateIndex
CREATE INDEX "IdentityChallenge_participantId_status_expiresAt_idx" ON "IdentityChallenge"("participantId", "status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "SignatureEvent_identityChallengeId_key" ON "SignatureEvent"("identityChallengeId");

-- CreateIndex
CREATE INDEX "SignatureEvent_envelopeId_signedAt_idx" ON "SignatureEvent"("envelopeId", "signedAt");

-- CreateIndex
CREATE INDEX "SignatureEvent_documentSha256_idx" ON "SignatureEvent"("documentSha256");

-- CreateIndex
CREATE UNIQUE INDEX "SignatureEvent_participantId_key" ON "SignatureEvent"("participantId");

-- CreateIndex
CREATE INDEX "SigningWorkflowEvent_envelopeId_createdAt_idx" ON "SigningWorkflowEvent"("envelopeId", "createdAt");

-- CreateIndex
CREATE INDEX "SigningWorkflowEvent_actorId_createdAt_idx" ON "SigningWorkflowEvent"("actorId", "createdAt");

-- CreateIndex
CREATE INDEX "DocumentDelivery_envelopeId_status_idx" ON "DocumentDelivery"("envelopeId", "status");

-- CreateIndex
CREATE INDEX "DocumentDelivery_status_nextAttemptAt_idx" ON "DocumentDelivery"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "DocumentDelivery_recipientEmail_idx" ON "DocumentDelivery"("recipientEmail");

-- CreateIndex
CREATE INDEX "DocumentDelivery_recipientParticipantId_idx" ON "DocumentDelivery"("recipientParticipantId");

-- CreateIndex
CREATE INDEX "DocumentDelivery_providerMessageId_idx" ON "DocumentDelivery"("providerMessageId");

-- CreateIndex
CREATE UNIQUE INDEX "FilingRecord_envelopeId_key" ON "FilingRecord"("envelopeId");

-- CreateIndex
CREATE INDEX "FilingRecord_status_submittedAt_idx" ON "FilingRecord"("status", "submittedAt");

-- CreateIndex
CREATE INDEX "FilingRecord_filingReference_idx" ON "FilingRecord"("filingReference");

-- CreateIndex
CREATE INDEX "ActorSigningDelegation_organizationId_workspaceId_actorId_s_idx" ON "ActorSigningDelegation"("organizationId", "workspaceId", "actorId", "status");

-- CreateIndex
CREATE INDEX "ActorSigningDelegation_signerUserId_status_idx" ON "ActorSigningDelegation"("signerUserId", "status");

-- CreateIndex
CREATE INDEX "ActorSigningDelegation_grantedByUserId_idx" ON "ActorSigningDelegation"("grantedByUserId");

-- CreateIndex
CREATE INDEX "ActorSigningDelegation_expiresAt_idx" ON "ActorSigningDelegation"("expiresAt");

-- CreateIndex
CREATE INDEX "Actor_responsibleManagerId_idx" ON "Actor"("responsibleManagerId");

-- AddForeignKey
ALTER TABLE "Organization" ADD CONSTRAINT "Organization_businessOwnerUserId_fkey" FOREIGN KEY ("businessOwnerUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Actor" ADD CONSTRAINT "Actor_responsibleManagerId_fkey" FOREIGN KEY ("responsibleManagerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrganizationEmailAccount" ADD CONSTRAINT "OrganizationEmailAccount_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrganizationEmailAccount" ADD CONSTRAINT "OrganizationEmailAccount_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SigningEnvelope" ADD CONSTRAINT "SigningEnvelope_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SigningEnvelope" ADD CONSTRAINT "SigningEnvelope_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SigningEnvelope" ADD CONSTRAINT "SigningEnvelope_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "Actor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SigningEnvelope" ADD CONSTRAINT "SigningEnvelope_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SigningParticipant" ADD CONSTRAINT "SigningParticipant_envelopeId_fkey" FOREIGN KEY ("envelopeId") REFERENCES "SigningEnvelope"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SigningParticipant" ADD CONSTRAINT "SigningParticipant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdentityChallenge" ADD CONSTRAINT "IdentityChallenge_participantId_fkey" FOREIGN KEY ("participantId") REFERENCES "SigningParticipant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SignatureEvent" ADD CONSTRAINT "SignatureEvent_envelopeId_fkey" FOREIGN KEY ("envelopeId") REFERENCES "SigningEnvelope"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SignatureEvent" ADD CONSTRAINT "SignatureEvent_participantId_fkey" FOREIGN KEY ("participantId") REFERENCES "SigningParticipant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SignatureEvent" ADD CONSTRAINT "SignatureEvent_identityChallengeId_fkey" FOREIGN KEY ("identityChallengeId") REFERENCES "IdentityChallenge"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SigningWorkflowEvent" ADD CONSTRAINT "SigningWorkflowEvent_envelopeId_fkey" FOREIGN KEY ("envelopeId") REFERENCES "SigningEnvelope"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SigningWorkflowEvent" ADD CONSTRAINT "SigningWorkflowEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentDelivery" ADD CONSTRAINT "DocumentDelivery_envelopeId_fkey" FOREIGN KEY ("envelopeId") REFERENCES "SigningEnvelope"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentDelivery" ADD CONSTRAINT "DocumentDelivery_recipientParticipantId_fkey" FOREIGN KEY ("recipientParticipantId") REFERENCES "SigningParticipant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FilingRecord" ADD CONSTRAINT "FilingRecord_envelopeId_fkey" FOREIGN KEY ("envelopeId") REFERENCES "SigningEnvelope"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FilingRecord" ADD CONSTRAINT "FilingRecord_filedById_fkey" FOREIGN KEY ("filedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActorSigningDelegation" ADD CONSTRAINT "ActorSigningDelegation_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActorSigningDelegation" ADD CONSTRAINT "ActorSigningDelegation_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActorSigningDelegation" ADD CONSTRAINT "ActorSigningDelegation_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "Actor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActorSigningDelegation" ADD CONSTRAINT "ActorSigningDelegation_signerUserId_fkey" FOREIGN KEY ("signerUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActorSigningDelegation" ADD CONSTRAINT "ActorSigningDelegation_grantedByUserId_fkey" FOREIGN KEY ("grantedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActorSigningDelegation" ADD CONSTRAINT "ActorSigningDelegation_revokedByUserId_fkey" FOREIGN KEY ("revokedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
