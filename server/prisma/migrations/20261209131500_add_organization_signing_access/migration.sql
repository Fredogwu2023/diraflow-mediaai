-- CreateTable
CREATE TABLE "OrganizationSigningAccess" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "grantedById" TEXT NOT NULL,
    "revokedById" TEXT,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OrganizationSigningAccess_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OrganizationSigningAccess_organizationId_revokedAt_idx" ON "OrganizationSigningAccess"("organizationId", "revokedAt");

CREATE INDEX "OrganizationSigningAccess_userId_revokedAt_idx" ON "OrganizationSigningAccess"("userId", "revokedAt");

CREATE INDEX "OrganizationSigningAccess_grantedById_idx" ON "OrganizationSigningAccess"("grantedById");

CREATE UNIQUE INDEX "OrganizationSigningAccess_organizationId_userId_key" ON "OrganizationSigningAccess"("organizationId", "userId");

-- AddForeignKey
ALTER TABLE "OrganizationSigningAccess" ADD CONSTRAINT "OrganizationSigningAccess_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "OrganizationSigningAccess" ADD CONSTRAINT "OrganizationSigningAccess_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "OrganizationSigningAccess" ADD CONSTRAINT "OrganizationSigningAccess_grantedById_fkey" FOREIGN KEY ("grantedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "OrganizationSigningAccess" ADD CONSTRAINT "OrganizationSigningAccess_revokedById_fkey" FOREIGN KEY ("revokedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
