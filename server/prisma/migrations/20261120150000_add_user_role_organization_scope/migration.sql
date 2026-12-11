-- Add nullable organization scope to existing user-role assignments.
ALTER TABLE "UserRole" ADD COLUMN "organizationId" TEXT;

-- Add the organization index.
CREATE INDEX "UserRole_organizationId_idx" ON "UserRole"("organizationId");

-- Link user-role assignments to their organisation.
ALTER TABLE "UserRole" ADD CONSTRAINT "UserRole_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
