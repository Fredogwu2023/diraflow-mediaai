-- CreateTable
CREATE TABLE "SigningInvitation" (
    "id" TEXT NOT NULL,
    "participantId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SigningInvitation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SigningInvitation_tokenHash_key" ON "SigningInvitation"("tokenHash");

-- CreateIndex
CREATE INDEX "SigningInvitation_participantId_createdAt_idx" ON "SigningInvitation"("participantId", "createdAt");

-- CreateIndex
CREATE INDEX "SigningInvitation_expiresAt_idx" ON "SigningInvitation"("expiresAt");

-- CreateIndex
CREATE INDEX "SigningInvitation_revokedAt_idx" ON "SigningInvitation"("revokedAt");

-- AddForeignKey
ALTER TABLE "SigningInvitation" ADD CONSTRAINT "SigningInvitation_participantId_fkey" FOREIGN KEY ("participantId") REFERENCES "SigningParticipant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
