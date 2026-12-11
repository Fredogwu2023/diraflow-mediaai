-- CreateEnum
CREATE TYPE "DocumentGovernanceProfile" AS ENUM ('GENERAL', 'ACTOR_CONTRACT');

-- CreateEnum
CREATE TYPE "DocumentGovernanceStatus" AS ENUM ('DRAFT', 'IN_REVIEW', 'APPROVED', 'REJECTED', 'LEGAL_SIGNING', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "DocumentGovernanceStageStatus" AS ENUM ('PENDING', 'ACTIVE', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "DocumentGovernanceReturnStatus" AS ENUM ('QUEUED', 'SENT', 'FAILED', 'REVOKED', 'EXPIRED', 'DOWNLOADED');

-- CreateEnum
CREATE TYPE "DocumentGovernanceReturnChallengeStatus" AS ENUM ('PENDING', 'VERIFIED', 'LOCKED', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "DocumentGovernanceDecision" AS ENUM ('APPROVE_AND_SIGN', 'REJECT');

-- CreateEnum
CREATE TYPE "DocumentGovernanceSignatureKind" AS ENUM ('DRAWN', 'UPLOADED');

-- CreateEnum
CREATE TYPE "DocumentGovernanceApproverScope" AS ENUM ('ORGANIZATION', 'WORKSPACE');

-- AlterTable
ALTER TABLE "SignatureEvent" ADD COLUMN     "actorIdentityChallengeId" TEXT,
ALTER COLUMN "identityChallengeId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "DocumentGovernanceTemplate" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "profile" "DocumentGovernanceProfile" NOT NULL DEFAULT 'GENERAL',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentGovernanceTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentGovernanceTemplateVersion" (
    "id" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "changeNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentGovernanceTemplateVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentGovernanceTemplateStage" (
    "id" TEXT NOT NULL,
    "templateVersionId" TEXT NOT NULL,
    "stageOrder" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "approverRoleId" TEXT NOT NULL,
    "approverScope" "DocumentGovernanceApproverScope" NOT NULL DEFAULT 'WORKSPACE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentGovernanceTemplateStage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentGovernanceWorkflow" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "workspaceId" TEXT,
    "actorId" TEXT,
    "createdById" TEXT NOT NULL,
    "legalSigningEnvelopeId" TEXT,
    "templateVersionId" TEXT,
    "resubmittedFromWorkflowId" TEXT,
    "reference" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "sourceModule" TEXT NOT NULL,
    "sourceRecordType" TEXT NOT NULL,
    "sourceRecordId" TEXT NOT NULL,
    "profile" "DocumentGovernanceProfile" NOT NULL DEFAULT 'GENERAL',
    "status" "DocumentGovernanceStatus" NOT NULL DEFAULT 'DRAFT',
    "currentStageOrder" INTEGER NOT NULL DEFAULT 1,
    "approvedAt" TIMESTAMP(3),
    "rejectedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentGovernanceWorkflow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentGovernanceVersion" (
    "id" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "filename" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "isApprovalCopy" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentGovernanceVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentGovernanceStage" (
    "id" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "stageOrder" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "assignedUserId" TEXT NOT NULL,
    "status" "DocumentGovernanceStageStatus" NOT NULL DEFAULT 'PENDING',
    "activatedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentGovernanceStage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentGovernanceAction" (
    "id" TEXT NOT NULL,
    "stageId" TEXT NOT NULL,
    "sourceVersionId" TEXT NOT NULL,
    "approvalCopyVersionId" TEXT,
    "sourceDocumentSha256" TEXT NOT NULL,
    "signerName" TEXT,
    "signerEmail" TEXT,
    "signatureImageMimeType" TEXT,
    "signatureImageSizeBytes" BIGINT,
    "signaturePlacement" JSONB,
    "userId" TEXT NOT NULL,
    "decision" "DocumentGovernanceDecision" NOT NULL,
    "reason" TEXT,
    "signatureKind" "DocumentGovernanceSignatureKind",
    "signatureStorageKey" TEXT,
    "signatureSha256" TEXT,
    "signedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentGovernanceAction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentGovernanceEvent" (
    "id" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "actorUserId" TEXT,
    "eventType" TEXT NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentGovernanceEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentGovernanceActorCase" (
    "id" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "representativeName" TEXT,
    "representativeEmail" TEXT,
    "representativeRelationship" TEXT,
    "productionRightsScope" TEXT,
    "assetPreservationRequirements" TEXT,
    "actorApprovalRequired" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentGovernanceActorCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ActorSigningIdentityChallenge" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "envelopeId" TEXT NOT NULL,
    "participantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "challengeHash" TEXT NOT NULL,
    "status" "IdentityChallengeStatus" NOT NULL DEFAULT 'PENDING',
    "verificationMethod" TEXT NOT NULL DEFAULT 'EMAIL_OTP',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ActorSigningIdentityChallenge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentGovernanceReturn" (
    "id" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "sourceVersionId" TEXT NOT NULL,
    "recipientUserId" TEXT NOT NULL,
    "recipientEmail" TEXT NOT NULL,
    "linkTokenHash" TEXT NOT NULL,
    "linkExpiresAt" TIMESTAMP(3) NOT NULL,
    "status" "DocumentGovernanceReturnStatus" NOT NULL DEFAULT 'QUEUED',
    "sentAt" TIMESTAMP(3),
    "downloadedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentGovernanceReturn_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentGovernanceReturnChallenge" (
    "id" TEXT NOT NULL,
    "returnId" TEXT NOT NULL,
    "recipientEmail" TEXT NOT NULL,
    "codeDigest" TEXT NOT NULL,
    "status" "DocumentGovernanceReturnChallengeStatus" NOT NULL DEFAULT 'PENDING',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "accessTokenHash" TEXT,
    "accessExpiresAt" TIMESTAMP(3),
    "downloadedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentGovernanceReturnChallenge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentGovernanceReturnEvent" (
    "id" TEXT NOT NULL,
    "returnId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "metadata" JSONB,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentGovernanceReturnEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DocumentGovernanceTemplate_organizationId_isActive_idx" ON "DocumentGovernanceTemplate"("organizationId", "isActive");

-- CreateIndex
CREATE INDEX "DocumentGovernanceTemplate_organizationId_profile_idx" ON "DocumentGovernanceTemplate"("organizationId", "profile");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentGovernanceTemplate_organizationId_name_key" ON "DocumentGovernanceTemplate"("organizationId", "name");

-- CreateIndex
CREATE INDEX "DocumentGovernanceTemplateVersion_templateId_createdAt_idx" ON "DocumentGovernanceTemplateVersion"("templateId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentGovernanceTemplateVersion_templateId_versionNumber_key" ON "DocumentGovernanceTemplateVersion"("templateId", "versionNumber");

-- CreateIndex
CREATE INDEX "DocumentGovernanceTemplateStage_approverRoleId_approverScop_idx" ON "DocumentGovernanceTemplateStage"("approverRoleId", "approverScope");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentGovernanceTemplateStage_templateVersionId_stageOrde_key" ON "DocumentGovernanceTemplateStage"("templateVersionId", "stageOrder");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentGovernanceWorkflow_legalSigningEnvelopeId_key" ON "DocumentGovernanceWorkflow"("legalSigningEnvelopeId");

-- CreateIndex
CREATE INDEX "DocumentGovernanceWorkflow_organizationId_status_createdAt_idx" ON "DocumentGovernanceWorkflow"("organizationId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "DocumentGovernanceWorkflow_workspaceId_status_idx" ON "DocumentGovernanceWorkflow"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "DocumentGovernanceWorkflow_sourceModule_sourceRecordType_so_idx" ON "DocumentGovernanceWorkflow"("sourceModule", "sourceRecordType", "sourceRecordId");

-- CreateIndex
CREATE INDEX "DocumentGovernanceWorkflow_actorId_idx" ON "DocumentGovernanceWorkflow"("actorId");

-- CreateIndex
CREATE INDEX "DocumentGovernanceWorkflow_resubmittedFromWorkflowId_idx" ON "DocumentGovernanceWorkflow"("resubmittedFromWorkflowId");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentGovernanceWorkflow_organizationId_reference_key" ON "DocumentGovernanceWorkflow"("organizationId", "reference");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentGovernanceVersion_storageKey_key" ON "DocumentGovernanceVersion"("storageKey");

-- CreateIndex
CREATE INDEX "DocumentGovernanceVersion_workflowId_createdAt_idx" ON "DocumentGovernanceVersion"("workflowId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentGovernanceVersion_workflowId_versionNumber_key" ON "DocumentGovernanceVersion"("workflowId", "versionNumber");

-- CreateIndex
CREATE INDEX "DocumentGovernanceStage_assignedUserId_status_idx" ON "DocumentGovernanceStage"("assignedUserId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentGovernanceStage_workflowId_stageOrder_key" ON "DocumentGovernanceStage"("workflowId", "stageOrder");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentGovernanceAction_approvalCopyVersionId_key" ON "DocumentGovernanceAction"("approvalCopyVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentGovernanceAction_signatureStorageKey_key" ON "DocumentGovernanceAction"("signatureStorageKey");

-- CreateIndex
CREATE INDEX "DocumentGovernanceAction_sourceVersionId_idx" ON "DocumentGovernanceAction"("sourceVersionId");

-- CreateIndex
CREATE INDEX "DocumentGovernanceAction_userId_createdAt_idx" ON "DocumentGovernanceAction"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentGovernanceAction_stageId_userId_key" ON "DocumentGovernanceAction"("stageId", "userId");

-- CreateIndex
CREATE INDEX "DocumentGovernanceEvent_workflowId_createdAt_idx" ON "DocumentGovernanceEvent"("workflowId", "createdAt");

-- CreateIndex
CREATE INDEX "DocumentGovernanceEvent_actorUserId_createdAt_idx" ON "DocumentGovernanceEvent"("actorUserId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentGovernanceActorCase_workflowId_key" ON "DocumentGovernanceActorCase"("workflowId");

-- CreateIndex
CREATE UNIQUE INDEX "ActorSigningIdentityChallenge_challengeHash_key" ON "ActorSigningIdentityChallenge"("challengeHash");

-- CreateIndex
CREATE INDEX "ActorSigningIdentityChallenge_organizationId_participantId__idx" ON "ActorSigningIdentityChallenge"("organizationId", "participantId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "ActorSigningIdentityChallenge_envelopeId_participantId_idx" ON "ActorSigningIdentityChallenge"("envelopeId", "participantId");

-- CreateIndex
CREATE INDEX "ActorSigningIdentityChallenge_userId_status_expiresAt_idx" ON "ActorSigningIdentityChallenge"("userId", "status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentGovernanceReturn_workflowId_key" ON "DocumentGovernanceReturn"("workflowId");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentGovernanceReturn_linkTokenHash_key" ON "DocumentGovernanceReturn"("linkTokenHash");

-- CreateIndex
CREATE INDEX "DocumentGovernanceReturn_status_linkExpiresAt_idx" ON "DocumentGovernanceReturn"("status", "linkExpiresAt");

-- CreateIndex
CREATE INDEX "DocumentGovernanceReturn_recipientUserId_createdAt_idx" ON "DocumentGovernanceReturn"("recipientUserId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentGovernanceReturnChallenge_accessTokenHash_key" ON "DocumentGovernanceReturnChallenge"("accessTokenHash");

-- CreateIndex
CREATE INDEX "DocumentGovernanceReturnChallenge_returnId_createdAt_idx" ON "DocumentGovernanceReturnChallenge"("returnId", "createdAt");

-- CreateIndex
CREATE INDEX "DocumentGovernanceReturnChallenge_recipientEmail_createdAt_idx" ON "DocumentGovernanceReturnChallenge"("recipientEmail", "createdAt");

-- CreateIndex
CREATE INDEX "DocumentGovernanceReturnChallenge_status_expiresAt_idx" ON "DocumentGovernanceReturnChallenge"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "DocumentGovernanceReturnChallenge_accessExpiresAt_downloade_idx" ON "DocumentGovernanceReturnChallenge"("accessExpiresAt", "downloadedAt");

-- CreateIndex
CREATE INDEX "DocumentGovernanceReturnEvent_returnId_createdAt_idx" ON "DocumentGovernanceReturnEvent"("returnId", "createdAt");

-- CreateIndex
CREATE INDEX "DocumentGovernanceReturnEvent_eventType_createdAt_idx" ON "DocumentGovernanceReturnEvent"("eventType", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SignatureEvent_actorIdentityChallengeId_key" ON "SignatureEvent"("actorIdentityChallengeId");

-- AddForeignKey
ALTER TABLE "DocumentGovernanceTemplate" ADD CONSTRAINT "DocumentGovernanceTemplate_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentGovernanceTemplate" ADD CONSTRAINT "DocumentGovernanceTemplate_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentGovernanceTemplateVersion" ADD CONSTRAINT "DocumentGovernanceTemplateVersion_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "DocumentGovernanceTemplate"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentGovernanceTemplateStage" ADD CONSTRAINT "DocumentGovernanceTemplateStage_templateVersionId_fkey" FOREIGN KEY ("templateVersionId") REFERENCES "DocumentGovernanceTemplateVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentGovernanceTemplateStage" ADD CONSTRAINT "DocumentGovernanceTemplateStage_approverRoleId_fkey" FOREIGN KEY ("approverRoleId") REFERENCES "Role"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentGovernanceWorkflow" ADD CONSTRAINT "DocumentGovernanceWorkflow_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentGovernanceWorkflow" ADD CONSTRAINT "DocumentGovernanceWorkflow_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentGovernanceWorkflow" ADD CONSTRAINT "DocumentGovernanceWorkflow_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "Actor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentGovernanceWorkflow" ADD CONSTRAINT "DocumentGovernanceWorkflow_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentGovernanceWorkflow" ADD CONSTRAINT "DocumentGovernanceWorkflow_legalSigningEnvelopeId_fkey" FOREIGN KEY ("legalSigningEnvelopeId") REFERENCES "SigningEnvelope"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentGovernanceWorkflow" ADD CONSTRAINT "DocumentGovernanceWorkflow_templateVersionId_fkey" FOREIGN KEY ("templateVersionId") REFERENCES "DocumentGovernanceTemplateVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentGovernanceWorkflow" ADD CONSTRAINT "DocumentGovernanceWorkflow_resubmittedFromWorkflowId_fkey" FOREIGN KEY ("resubmittedFromWorkflowId") REFERENCES "DocumentGovernanceWorkflow"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentGovernanceVersion" ADD CONSTRAINT "DocumentGovernanceVersion_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "DocumentGovernanceWorkflow"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentGovernanceVersion" ADD CONSTRAINT "DocumentGovernanceVersion_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentGovernanceStage" ADD CONSTRAINT "DocumentGovernanceStage_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "DocumentGovernanceWorkflow"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentGovernanceStage" ADD CONSTRAINT "DocumentGovernanceStage_assignedUserId_fkey" FOREIGN KEY ("assignedUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentGovernanceAction" ADD CONSTRAINT "DocumentGovernanceAction_stageId_fkey" FOREIGN KEY ("stageId") REFERENCES "DocumentGovernanceStage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentGovernanceAction" ADD CONSTRAINT "DocumentGovernanceAction_sourceVersionId_fkey" FOREIGN KEY ("sourceVersionId") REFERENCES "DocumentGovernanceVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentGovernanceAction" ADD CONSTRAINT "DocumentGovernanceAction_approvalCopyVersionId_fkey" FOREIGN KEY ("approvalCopyVersionId") REFERENCES "DocumentGovernanceVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentGovernanceAction" ADD CONSTRAINT "DocumentGovernanceAction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentGovernanceEvent" ADD CONSTRAINT "DocumentGovernanceEvent_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "DocumentGovernanceWorkflow"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentGovernanceEvent" ADD CONSTRAINT "DocumentGovernanceEvent_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentGovernanceActorCase" ADD CONSTRAINT "DocumentGovernanceActorCase_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "DocumentGovernanceWorkflow"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SignatureEvent" ADD CONSTRAINT "SignatureEvent_actorIdentityChallengeId_fkey" FOREIGN KEY ("actorIdentityChallengeId") REFERENCES "ActorSigningIdentityChallenge"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActorSigningIdentityChallenge" ADD CONSTRAINT "ActorSigningIdentityChallenge_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActorSigningIdentityChallenge" ADD CONSTRAINT "ActorSigningIdentityChallenge_envelopeId_fkey" FOREIGN KEY ("envelopeId") REFERENCES "SigningEnvelope"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActorSigningIdentityChallenge" ADD CONSTRAINT "ActorSigningIdentityChallenge_participantId_fkey" FOREIGN KEY ("participantId") REFERENCES "SigningParticipant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActorSigningIdentityChallenge" ADD CONSTRAINT "ActorSigningIdentityChallenge_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentGovernanceReturn" ADD CONSTRAINT "DocumentGovernanceReturn_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "DocumentGovernanceWorkflow"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentGovernanceReturn" ADD CONSTRAINT "DocumentGovernanceReturn_sourceVersionId_fkey" FOREIGN KEY ("sourceVersionId") REFERENCES "DocumentGovernanceVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentGovernanceReturn" ADD CONSTRAINT "DocumentGovernanceReturn_recipientUserId_fkey" FOREIGN KEY ("recipientUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentGovernanceReturnChallenge" ADD CONSTRAINT "DocumentGovernanceReturnChallenge_returnId_fkey" FOREIGN KEY ("returnId") REFERENCES "DocumentGovernanceReturn"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentGovernanceReturnEvent" ADD CONSTRAINT "DocumentGovernanceReturnEvent_returnId_fkey" FOREIGN KEY ("returnId") REFERENCES "DocumentGovernanceReturn"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
