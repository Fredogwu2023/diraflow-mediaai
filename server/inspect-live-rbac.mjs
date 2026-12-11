import "dotenv/config";
import { prisma } from "./src/lib/prisma.js";

try {
  const db = await prisma.$queryRawUnsafe("SELECT current_database() AS database");
  if (db[0].database !== "diraflow_mediaai") throw new Error("Wrong database: " + db[0].database);
  const roles = await prisma.userRole.findMany({ select: { userId: true, workspaceId: true, role: { select: { name: true } } } });
  const orgs = await prisma.organizationMember.findMany({ select: { userId: true, organizationId: true } });
  const workspaces = await prisma.workspaceMember.findMany({ select: { userId: true, workspaceId: true, workspace: { select: { organizationId: true } } } });
  console.log(JSON.stringify({ database: db[0].database, roles, orgs, workspaces }, null, 2));
} finally {
  await prisma.$disconnect();
}
