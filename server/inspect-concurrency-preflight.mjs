import "dotenv/config";

const url = new URL(process.env.DATABASE_URL);
url.pathname = "/diraflow_mediaai_concurrency_test";
process.env.DATABASE_URL = url.toString();

const { prisma } = await import("./src/lib/prisma.js");

try {
  const campaigns = await prisma.$queryRaw`
    SELECT COUNT(*)::int AS count FROM "CommercialCampaign"
  `;

  const invalidAdmins = await prisma.$queryRaw`
    SELECT COUNT(*)::int AS count
    FROM "UserRole" ur
    JOIN "Role" r ON r.id = ur."roleId"
    WHERE r.name = 'Organization Admin'
      AND (ur."organizationId" IS NULL OR ur."workspaceId" IS NOT NULL)
  `;

  const duplicateAdmins = await prisma.$queryRaw`
    SELECT ur."organizationId", COUNT(*)::int AS count
    FROM "UserRole" ur
    JOIN "Role" r ON r.id = ur."roleId"
    WHERE r.name = 'Organization Admin'
    GROUP BY ur."organizationId"
    HAVING COUNT(*) > 1
  `;

  const columns = await prisma.$queryRaw`
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND (
        (table_name = 'CommercialCampaign' AND column_name = 'advertisingPurpose')
        OR (table_name = 'UserRole' AND column_name = 'isOrganizationAdmin')
        OR (table_name = 'Organization' AND column_name = 'businessOwnerUserId')
      )
    ORDER BY table_name, column_name
  `;

  console.log("CommercialCampaign row count:", campaigns[0].count);
  console.log("Invalid Admin assignments:", invalidAdmins[0].count);
  console.log("Organisations with duplicate Admin assignments:", JSON.stringify(duplicateAdmins));
  console.log("Relevant columns already present:", JSON.stringify(columns, null, 2));
} finally {
  await prisma.$disconnect();
}
