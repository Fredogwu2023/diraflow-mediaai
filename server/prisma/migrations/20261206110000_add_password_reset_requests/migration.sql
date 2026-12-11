CREATE TABLE "PasswordResetRequest" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "emailHash" TEXT NOT NULL,
    "ipHash" TEXT NOT NULL,
    "tokenHash" TEXT,
    "expiresAt" TIMESTAMP(3),
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PasswordResetRequest_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PasswordResetRequest_tokenHash_key"
ON "PasswordResetRequest"("tokenHash");

CREATE INDEX "PasswordResetRequest_emailHash_createdAt_idx"
ON "PasswordResetRequest"("emailHash", "createdAt");

CREATE INDEX "PasswordResetRequest_ipHash_createdAt_idx"
ON "PasswordResetRequest"("ipHash", "createdAt");

CREATE INDEX "PasswordResetRequest_userId_createdAt_idx"
ON "PasswordResetRequest"("userId", "createdAt");

CREATE INDEX "PasswordResetRequest_expiresAt_idx"
ON "PasswordResetRequest"("expiresAt");

ALTER TABLE "PasswordResetRequest"
ADD CONSTRAINT "PasswordResetRequest_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "User"("id")
ON DELETE SET NULL ON UPDATE CASCADE;
