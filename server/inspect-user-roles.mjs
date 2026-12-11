import { prisma } from "./src/lib/prisma.js";

try {
  const orgMemberships = await prisma.organizationMember.findMany({
    include: {
      user: { select: { email: true } },
      organization: { select: { id: true, name: true } }
    }
  });

  console.log("\nORGANISATION MEMBERSHIPS");
  console.table(orgMemberships.map(x => ({
    email: x.user.email,
    organization: x.organization.name,
    organizationId: x.organizationId
  })));

  const workspaceMemberships = await prisma.workspaceMember.findMany({
    include: {
      user: { select: { email: true } },
      workspace: {
        include: {
          organization: { select: { id: true, name: true } }
        }
      }
    }
  });

  console.log("\nWORKSPACE MEMBERSHIPS");
  console.table(workspaceMemberships.map(x => ({
    email: x.user.email,
    workspace: x.workspace.name,
    workspaceId: x.workspaceId,
    organization: x.workspace.organization.name,
    organizationId: x.workspace.organizationId
  })));
} catch (error) {
  console.error(error);
} finally {
  await prisma.$disconnect();
}
