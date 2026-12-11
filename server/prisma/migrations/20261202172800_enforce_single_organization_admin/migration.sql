-- Organization Admin migration preflight
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "UserRole" ur
    JOIN "Role" r ON r.id = ur."roleId"
    WHERE r.name = 'Organization Admin'
      AND (ur."organizationId" IS NULL OR ur."workspaceId" IS NOT NULL)
  ) THEN
    RAISE EXCEPTION
      'Migration stopped: an Organization Admin assignment is not organisation-scoped.';
  END IF;

  IF EXISTS (
    SELECT ur."organizationId"
    FROM "UserRole" ur
    JOIN "Role" r ON r.id = ur."roleId"
    WHERE r.name = 'Organization Admin'
    GROUP BY ur."organizationId"
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION
      'Migration stopped: an organisation already has multiple Organization Admin assignments.';
  END IF;
END;
$$;
ALTER TABLE "UserRole"
ADD COLUMN "isOrganizationAdmin" BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE "UserRole" ur
SET "isOrganizationAdmin" = TRUE
FROM "Role" r
WHERE r.id = ur."roleId"
  AND r.name = 'Organization Admin'
  AND ur."organizationId" IS NOT NULL
  AND ur."workspaceId" IS NULL;

CREATE OR REPLACE FUNCTION enforce_single_organization_admin()
RETURNS TRIGGER AS $$
DECLARE
  assigned_role_name TEXT;
BEGIN
  SELECT name
  INTO assigned_role_name
  FROM "Role"
  WHERE id = NEW."roleId";

  IF assigned_role_name = 'Organization Admin' THEN
    IF NEW."organizationId" IS NULL OR NEW."workspaceId" IS NOT NULL THEN
      RAISE EXCEPTION
        'Organization Admin must be assigned at organisation scope.'
        USING ERRCODE = '23514';
    END IF;

    NEW."isOrganizationAdmin" := TRUE;
  ELSE
    NEW."isOrganizationAdmin" := FALSE;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER user_role_single_organization_admin
BEFORE INSERT OR UPDATE
ON "UserRole"
FOR EACH ROW
EXECUTE FUNCTION enforce_single_organization_admin();

CREATE UNIQUE INDEX "UserRole_one_organization_admin"
ON "UserRole" ("organizationId")
WHERE "isOrganizationAdmin" = TRUE;