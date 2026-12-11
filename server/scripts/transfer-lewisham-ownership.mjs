import dotenv from "dotenv";

dotenv.config({ path: ".env", quiet: true });

const { prisma } = await import("../src/lib/prisma.js");

const EXPECTED = {
  organizationId: "cmtbmnka50000a0uh9kip5ksj",
  organizationName: "Lewisham Multi Solutions Limited",
  workspaceId: "cmtbmq41b0000m0uha2q8uhcm",
  currentOwnerId: "cmvf7jtdh0000g8uhx34jup02",
  currentOwnerEmail: "fredogwu@gmail.com",
  newOwnerId: "cmxbjseew00022ouhdmzkx651",
  newOwnerEmail: "fredogwu@lewishammultisolutions.com",
  approverId: "cmvf7xiaz0006g8uhz8859227",
};

try {
  const result = await prisma.$transaction(async (tx) => {
    const organization = await tx.organization.findUnique({
      where: { id: EXPECTED.organizationId },
    });

    if (
      !organization ||
      organization.name !== EXPECTED.organizationName ||
      organization.businessOwnerUserId !== EXPECTED.currentOwnerId ||
      !organization.isActive
    ) {
      throw new Error("Organisation precondition failed. No changes made.");
    }

    const workspace = await tx.workspace.findUnique({
      where: { id: EXPECTED.workspaceId },
    });

    if (
      !workspace ||
      workspace.organizationId !== organization.id ||
      workspace.name !== "Main Workspace" ||
      !workspace.isActive
    ) {
      throw new Error("Main Workspace precondition failed. No changes made.");
    }

    const [oldOwner, newOwner, approver] = await Promise.all([
      tx.user.findUnique({ where: { id: EXPECTED.currentOwnerId } }),
      tx.user.findUnique({ where: { id: EXPECTED.newOwnerId } }),
      tx.user.findUnique({ where: { id: EXPECTED.approverId } }),
    ]);

    if (
      !oldOwner?.isActive ||
      oldOwner.email !== EXPECTED.currentOwnerEmail ||
      !newOwner?.isActive ||
      newOwner.email !== EXPECTED.newOwnerEmail ||
      !approver?.isActive
    ) {
      throw new Error("User identity or active-status precondition failed.");
    }

    const adminAssignments = await tx.userRole.findMany({
      where: {
        organizationId: organization.id,
        isOrganizationAdmin: true,
      },
      include: { role: { select: { name: true } } },
    });

    if (
      adminAssignments.length !== 1 ||
      adminAssignments[0].userId !== oldOwner.id ||
      adminAssignments[0].workspaceId !== null ||
      adminAssignments[0].role.name !== "Organization Admin"
    ) {
      throw new Error(
        "Expected exactly one Gmail Organisation Admin assignment. No changes made."
      );
    }

    const existingNewOwnerRoles = await tx.userRole.findMany({
      where: {
        userId: newOwner.id,
        organizationId: organization.id,
      },
    });

    if (existingNewOwnerRoles.length > 0) {
      throw new Error(
        "Corporate account already has an organisation role here. Review before proceeding."
      );
    }

    const approverAssignment = await tx.userRole.findFirst({
      where: {
        userId: approver.id,
        organizationId: organization.id,
        workspaceId: null,
        role: { name: "Approver" },
      },
    });

    if (!approverAssignment) {
      throw new Error("Collins's existing Approver assignment was not found.");
    }

    const adminRole = await tx.role.findUnique({
      where: { name: "Organization Admin" },
    });

    if (!adminRole) {
      throw new Error("Organization Admin role is missing.");
    }

    const oldOwnerMembership = await tx.organizationMember.findFirst({
      where: {
        organizationId: organization.id,
        userId: oldOwner.id,
      },
    });

    const oldOwnerWorkspaceMembership = await tx.workspaceMember.findFirst({
      where: {
        workspaceId: workspace.id,
        userId: oldOwner.id,
      },
    });

    if (!oldOwnerMembership || !oldOwnerWorkspaceMembership) {
      throw new Error("Existing Gmail membership is incomplete. No changes made.");
    }

    // Add the corporate account to the organisation and its Main Workspace.
    const corporateMembership = await tx.organizationMember.findFirst({
      where: {
        organizationId: organization.id,
        userId: newOwner.id,
      },
    });

    if (!corporateMembership) {
      await tx.organizationMember.create({
        data: {
          organizationId: organization.id,
          userId: newOwner.id,
        },
      });
    }

    const corporateWorkspaceMembership =
      await tx.workspaceMember.findFirst({
        where: {
          workspaceId: workspace.id,
          userId: newOwner.id,
        },
      });

    if (!corporateWorkspaceMembership) {
      await tx.workspaceMember.create({
        data: {
          workspaceId: workspace.id,
          userId: newOwner.id,
        },
      });
    }

    // Transfer the sole Organisation Admin assignment.
    await tx.userRole.delete({
      where: { id: adminAssignments[0].id },
    });

    await tx.userRole.create({
      data: {
        userId: newOwner.id,
        roleId: adminRole.id,
        organizationId: organization.id,
        workspaceId: null,
      },
    });

    // Transfer registered ownership.
    await tx.organization.update({
      where: { id: organization.id },
      data: { businessOwnerUserId: newOwner.id },
    });

    return {
      organization: organization.name,
      newOwner: newOwner.email,
      previousOwner: oldOwner.email,
      organisationMembershipAdded: !corporateMembership,
      workspaceMembershipAdded: !corporateWorkspaceMembership,
      adminTransferred: true,
      approverPreserved: approverAssignment.id,
    };
  }, { isolationLevel: "Serializable" });

  console.log("\nOrganisation ownership transfer completed:");
  console.log(JSON.stringify(result, null, 2));
} finally {
  await prisma.$disconnect();
}
