-- Add advertiser classification without changing existing campaign records.
CREATE TYPE "CommercialAdvertiserType" AS ENUM (
  'BUSINESS',
  'ACADEMIC',
  'INSTITUTION',
  'ORGANISATION',
  'BLOGGER',
  'MEDIA_CONTENT_CREATOR'
);

ALTER TABLE "CommercialCampaign"
ADD COLUMN "advertiserType" "CommercialAdvertiserType";