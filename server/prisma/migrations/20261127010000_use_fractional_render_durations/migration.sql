ALTER TABLE "VideoRenderJob"
  ALTER COLUMN "commercialDurationSeconds" TYPE DOUBLE PRECISION
  USING "commercialDurationSeconds"::DOUBLE PRECISION,
  ALTER COLUMN "finalDurationSeconds" TYPE DOUBLE PRECISION
  USING "finalDurationSeconds"::DOUBLE PRECISION;
