import dotenv from "dotenv";
dotenv.config({ path: ".env", quiet: true });

const { prisma } = await import("../src/lib/prisma.js");

const email = "fredogwu@lewishammultisolutions.com";

try {
  await prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({
      where: { email },
      select: { id: true, email: true, isActive: true },
    });

    if (!user || !user.isActive) {
      throw new Error("Corporate account not found or inactive. No changes made.");
    }

    const role = await tx.role.findFirst({
      where: {
        name: "platform_admin",
        permissions: {
          some: {
            permission: { name: "platform:manage" },
          },
        },
      },
      select: { id: true, name: true },
    });

    if (!role) {
      throw new Error("Required platform_admin role or platform:manage permission is missing. No changes made.");
    }

    const existingAssignments = await tx.userRole.findMany({
      where: {
        userId: user.id,
        roleId: role.id,
        organizationId: null,
        workspaceId: null,
      },
      select: { id: true },
    });

    if (existingAssignments.length > 1) {
      throw new Error("Duplicate global platform_admin assignments found. No changes made.");
    }

    const existingAdmin = await tx.platformAdministrator.findUnique({
      where: { userId: user.id },
      select: { id: true, status: true },
    });

    if (existingAdmin) {
      await tx.platformAdministrator.update({
        where: { userId: user.id },
        data: { status: "ACTIVE" },
      });
    } else {
      await tx.platformAdministrator.create({
        data: { userId: user.id, status: "ACTIVE" },
      });
    }

    if (existingAssignments.length === 0) {
      await tx.userRole.create({
        data: {
          userId: user.id,
          roleId: role.id,
          organizationId: null,
          workspaceId: null,
          isOrganizationAdmin: false,
        },
      });
    }

    console.log("Global Super Admin grant applied for:", email);
  });

  const result = await prisma.user.findUnique({
    where: { email },
    select: {
      email: true,
      isActive: true,
      platformAdministrator: true,
      userRoles: {
        where: { organizationId: null, workspaceId: null },
        select: {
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
    email: result.email,
    isActive: result.isActive,
    platformAdministrator: result.platformAdministrator,
    globalRoles: result.userRoles.map((item) => ({
      role: item.role.name,
      permissions: item.role.permissions.map((p) => p.permission.name),
    })),
  }, null, 2));
} finally {
  await prisma.$disconnect();
}
