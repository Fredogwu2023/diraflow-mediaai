export async function isActivePlatformAdministrator(prisma, userId) {
  if (!prisma || !userId) return false;

  const administrator = await prisma.platformAdministrator.findFirst({
    where: {
      userId,
      status: "ACTIVE",
    },
    select: { id: true },
  });

  if (!administrator) return false;

  const platformRole = await prisma.userRole.findFirst({
    where: {
      userId,
      organizationId: null,
      workspaceId: null,
      role: {
        name: "platform_admin",
        permissions: {
          some: {
            permission: { name: "platform:manage" },
          },
        },
      },
    },
    select: { id: true },
  });

  return Boolean(platformRole);
}
