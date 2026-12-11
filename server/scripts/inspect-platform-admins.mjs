import dotenv from "dotenv";
dotenv.config({ path: ".env", quiet: true });

const { prisma } = await import("../src/lib/prisma.js");

const emails = [
  "fredogwu@gmail.com",
  "fredogwu@lewishammultisolutions.com",
];

try {
  for (const email of emails) {
    const user = await prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        email: true,
        isActive: true,
        platformAdministrator: true,
        userRoles: {
          where: { organizationId: null, workspaceId: null },
          select: {
            id: true,
            role: {
              select: {
                name: true,
                permissions: {
                  select: {
                    permission: { select: { name: true } },
                  },
                },
              },
            },
          },
        },
      },
    });

    console.log(JSON.stringify({
      email,
      userId: user?.id ?? null,
      isActive: user?.isActive ?? false,
      platformAdministrator: user?.platformAdministrator ?? null,
      globalRoles: user?.userRoles?.map((assignment) => ({
        assignmentId: assignment.id,
        role: assignment.role.name,
        permissions: assignment.role.permissions.map(
          (entry) => entry.permission.name
        ),
      })) ?? [],
    }, null, 2));
  }
} finally {
  await prisma.$disconnect();
}
