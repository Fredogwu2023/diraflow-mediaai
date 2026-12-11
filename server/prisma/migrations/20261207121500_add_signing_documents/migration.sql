-- Add package-level integrity fields while preserving legacy document fields.
ALTER TABLE "SigningEnvelope" ADD COLUMN "packageSha256" TEXT;
ALTER TABLE "SigningEnvelope" ADD COLUMN "packageDocumentCount" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "SignatureEvent" ADD COLUMN "packageSha256" TEXT;

-- Store each source PDF independently and preserve its package order.
CREATE TABLE "SigningDocument" (
    "id" TEXT NOT NULL,
    "envelopeId" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,
    "title" TEXT,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SigningDocument_pkey" PRIMARY KEY ("id")
);

-- Backfill every existing envelope as a one-document package.
INSERT INTO "SigningDocument" (
    "id", "envelopeId", "filename", "mimeType", "sizeBytes",
    "storageKey", "sha256", "sortOrder", "title", "description", "createdAt"
)
SELECT
    'legacy_' || "id", "id", "documentFilename", "documentMimeType",
    "documentSizeBytes", "documentStorageKey", "documentSha256",
    0, "title", "description", "createdAt"
FROM "SigningEnvelope";

CREATE UNIQUE INDEX "SigningDocument_storageKey_key" ON "SigningDocument"("storageKey");
CREATE UNIQUE INDEX "SigningDocument_envelopeId_sortOrder_key" ON "SigningDocument"("envelopeId", "sortOrder");
CREATE INDEX "SigningDocument_envelopeId_idx" ON "SigningDocument"("envelopeId");
CREATE INDEX "SignatureEvent_packageSha256_idx" ON "SignatureEvent"("packageSha256");

ALTER TABLE "SigningDocument" ADD CONSTRAINT "SigningDocument_envelopeId_fkey"
FOREIGN KEY ("envelopeId") REFERENCES "SigningEnvelope"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Record each signer-to-document association with the document hash at signing time.
CREATE TABLE "SigningDocumentSignature" (
    "id" TEXT NOT NULL,
    "signatureEventId" TEXT NOT NULL,
    "signingDocumentId" TEXT NOT NULL,
    "documentSha256" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SigningDocumentSignature_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SigningDocumentSignature_signatureEventId_signingDocumentId_key"
ON "SigningDocumentSignature"("signatureEventId", "signingDocumentId");

CREATE INDEX "SigningDocumentSignature_signatureEventId_idx"
ON "SigningDocumentSignature"("signatureEventId");

CREATE INDEX "SigningDocumentSignature_signingDocumentId_idx"
ON "SigningDocumentSignature"("signingDocumentId");

ALTER TABLE "SigningDocumentSignature"
ADD CONSTRAINT "SigningDocumentSignature_signatureEventId_fkey"
FOREIGN KEY ("signatureEventId") REFERENCES "SignatureEvent"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "SigningDocumentSignature"
ADD CONSTRAINT "SigningDocumentSignature_signingDocumentId_fkey"
FOREIGN KEY ("signingDocumentId") REFERENCES "SigningDocument"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;
-- Backfill historical signer-to-document traceability.
INSERT INTO "SigningDocumentSignature" (
    "id", "signatureEventId", "signingDocumentId", "documentSha256", "createdAt"
)
SELECT
    'legacy_' || se."id" || '_' || sd."id",
    se."id",
    sd."id",
    se."documentSha256",
    se."createdAt"
FROM "SignatureEvent" se
JOIN "SigningDocument" sd
    ON sd."envelopeId" = se."envelopeId"
WHERE sd."sortOrder" = 0;