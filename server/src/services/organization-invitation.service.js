import { createHash, randomBytes } from "node:crypto";
import { prisma } from "../lib/prisma.js";
import { hashPassword } from "./auth.service.js";
import { sendOrganizationEmail } from "./organization-email.service.js";
import { createAuditLog } from "./audit.service.js";

const INVITATION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

function invitationError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function buildInvitationUrl(token, publicBaseUrl) {
  if (!publicBaseUrl) {
    throw invitationError(
      "The organisation invitation public URL is not configured.",
      503
    );
  }

  let url;

  try {
    url = new URL(publicBaseUrl);
  } catch {
    throw invitationError("The organisation invitation URL is invalid.", 503);
  }

  if (
    url.protocol !== "https:" &&
    url.hostname !== "localhost" &&
    url.hostname !== "127.0.0.1"
  ) {
    throw invitationError("The invitation URL must use HTTPS.", 503);
  }

  url.pathname = `${url.pathname.replace(/\/+$/, "")}/accept-invitation`;
  url.searchParams.set("token", token);

  return url.toString();
}

async function requireOrganizationAdmin(tx, organizationId, userId) {
  const organization = await tx.organization.findFirst({
    where: { id: organizationId, isActive: true },
    select: { id: true, name: true },
  });

  if (!organization) {
    throw invitationError("The organisation is unavailable.", 404);
  }

  const membership = await tx.organizationMember.findFirst({
    where: { organizationId, userId },
    select: { id: true },
  });

  if (!membership) {
    throw invitationError("Organisation membership is required.", 403);
  }

  const assignment = await tx.userRole.findFirst({
    where: {
      userId,
      organizationId,
      workspaceId: null,
      isOrganizationAdmin: true,
      role: { name: "Organization Admin" },
    },
    select: { id: true },
  });

  if (!assignment) {
    throw invitationError(
      "Only the Organization Admin can manage organisation invitations.",
      403
    );
  }

  return organization;
}

async function getPermittedRole(tx, roleId) {
  if (typeof roleId !== "string" || !roleId.trim()) {
    throw invitationError("A valid organisation role is required.");
  }

  const role = await tx.role.findUnique({
    where: { id: roleId.trim() },
    include: {
      permissions: {
        include: { permission: true },
      },
    },
  });

  if (!role) {
    throw invitationError("The selected role does not exist.", 404);
  }

  if (
    role.name === "Organization Admin" ||
    role.name === "platform_admin" ||
    role.permissions.some(
      (entry) => entry.permission?.name === "platform:manage"
    )
  ) {
    throw invitationError(
      "Protected administrator roles cannot be granted through invitations.",
      403
    );
  }

  return role;
}

export async function listAssignableOrganizationRoles({
  organizationId,
  requestingUserId,
  prismaClient = prisma,
}) {
  return prismaClient.$transaction(async (tx) => {
    await requireOrganizationAdmin(tx, organizationId, requestingUserId);

    const roles = await tx.role.findMany({
      orderBy: { name: "asc" },
      include: {
        permissions: {
          include: { permission: true },
        },
      },
    });

    return roles
      .filter(
        (role) =>
          role.name !== "Organization Admin" &&
          role.name !== "platform_admin" &&
          !role.permissions.some(
            (entry) => entry.permission?.name === "platform:manage"
          )
      )
      .map(({ id, name, description }) => ({ id, name, description }));
  });
}
function invitationEmail({ organization, role, invitationUrl, workspace }) {
  const organizationName = escapeHtml(organization.name);
  const roleName = escapeHtml(role.name);
  const workspaceText = workspace
    ? `Workspace: ${escapeHtml(workspace.name)}`
    : "Organisation-wide access";

  return {
    subject: `Invitation to join ${organization.name}`,
    text: [
      `You have been invited to join ${organization.name}.`,
      `Role: ${role.name}`,
      workspace ? `Workspace: ${workspace.name}` : "Access: Organisation-wide",
      "",
      `Accept your invitation: ${invitationUrl}`,
      "",
      "This invitation expires in seven days.",
      "If you were not expecting this invitation, you can ignore this email.",
    ].join("\n"),
    html: [
      `<p>You have been invited to join <strong>${organizationName}</strong>.</p>`,
      `<p>Role: <strong>${roleName}</strong></p>`,
      `<p>${workspaceText}</p>`,
      `<p><a href="${escapeHtml(invitationUrl)}">Accept invitation</a></p>`,
      "<p>This invitation expires in seven days.</p>",
      "<p>If you were not expecting this invitation, you can ignore this email.</p>",
    ].join(""),
  };
}

export async function createOrganizationInvitation({
  organizationId,
  workspaceId = null,
  invitedById,
  email,
  roleId,
  ipAddress = null,
  userAgent = null,
  prismaClient = prisma,
  sendEmail = sendOrganizationEmail,
  publicBaseUrl =
    process.env.ORGANIZATION_INVITATION_PUBLIC_URL ||
    process.env.SIGNING_PUBLIC_URL,
  now = new Date(),
}) {
  if (!organizationId || !invitedById) {
    throw invitationError("Organisation and inviting user are required.");
  }

  if (typeof email !== "string" || !email.trim()) {
    throw invitationError("A valid email address is required.");
  }

  const normalizedEmail = email.trim().toLowerCase();

  if (
    normalizedEmail.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)
  ) {
    throw invitationError("A valid email address is required.");
  }

  const token = randomBytes(32).toString("base64url");
  const tokenHash = hashToken(token);
  const invitationUrl = buildInvitationUrl(token, publicBaseUrl);
  const expiresAt = new Date(now.getTime() + INVITATION_LIFETIME_MS);

  const prepared = await prismaClient.$transaction(async (tx) => {
    const organization = await requireOrganizationAdmin(
      tx,
      organizationId,
      invitedById
    );

    const role = await getPermittedRole(tx, roleId);

    let workspace = null;

    if (workspaceId) {
      workspace = await tx.workspace.findFirst({
        where: {
          id: workspaceId,
          organizationId,
          isActive: true,
        },
        select: { id: true, name: true },
      });

      if (!workspace) {
        throw invitationError(
          "The selected workspace is unavailable in this organisation.",
          404
        );
      }
    }

    const existingUser = await tx.user.findUnique({
      where: { email: normalizedEmail },
      select: { id: true },
    });

    if (existingUser) {
      const existingMembership = await tx.organizationMember.findFirst({
        where: {
          organizationId,
          userId: existingUser.id,
        },
        select: { id: true },
      });

      if (existingMembership) {
        throw invitationError(
          "This user is already a member of the organisation.",
          409
        );
      }
    }

    const activeInvitation = await tx.organizationInvitation.findFirst({
      where: {
        organizationId,
        email: normalizedEmail,
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: now },
      },
      select: { id: true },
    });

    if (activeInvitation) {
      throw invitationError(
        "An active invitation already exists for this email address.",
        409
      );
    }

    await tx.organizationInvitation.updateMany({
      where: {
        organizationId,
        email: normalizedEmail,
        acceptedAt: null,
        revokedAt: null,
      },
      data: { revokedAt: now },
    });

    const invitation = await tx.organizationInvitation.create({
      data: {
        organizationId,
        workspaceId: workspace?.id ?? null,
        invitedById,
        roleId: role.id,
        email: normalizedEmail,
        tokenHash,
        expiresAt,
      },
    });

    await createAuditLog({
      organizationId,
      workspaceId: workspace?.id ?? null,
      userId: invitedById,
      action: "ORGANIZATION_INVITATION_CREATED",
      resource: "OrganizationInvitation",
      resourceId: invitation.id,
      metadata: {
        email: normalizedEmail,
        roleId: role.id,
        roleName: role.name,
        workspaceId: workspace?.id ?? null,
        expiresAt: expiresAt.toISOString(),
      },
      ipAddress,
      userAgent,
      prismaClient: tx,
    });

    return { organization, role, workspace, invitation };
  }, { isolationLevel: "Serializable" });

  const message = invitationEmail({
    organization: prepared.organization,
    role: prepared.role,
    workspace: prepared.workspace,
    invitationUrl,
  });

  try {
    await sendEmail({
      organizationId,
      to: normalizedEmail,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
  } catch {
    await prismaClient.organizationInvitation.update({
      where: { id: prepared.invitation.id },
      data: { revokedAt: new Date() },
    }).catch((error) => {
      console.error("Failed to revoke undelivered organisation invitation:", error);
    });

    throw invitationError(
      "The invitation email could not be sent. The invitation was revoked where possible.",
      502
    );
  }

  return {
    invitationId: prepared.invitation.id,
    email: normalizedEmail,
    role: prepared.role.name,
    workspace: prepared.workspace?.name ?? null,
    expiresAt,
    deliveryStatus: "SENT",
  };
}

export async function listOrganizationInvitations({
  organizationId,
  requestingUserId,
  prismaClient = prisma,
}) {
  return prismaClient.$transaction(async (tx) => {
    await requireOrganizationAdmin(tx, organizationId, requestingUserId);

    return tx.organizationInvitation.findMany({
      where: { organizationId },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: {
        id: true,
        email: true,
        expiresAt: true,
        acceptedAt: true,
        revokedAt: true,
        createdAt: true,
        workspace: { select: { id: true, name: true } },
        role: { select: { id: true, name: true } },
        invitedBy: {
          select: { id: true, firstName: true, lastName: true },
        },
      },
    });
  });
}

export async function revokeOrganizationInvitation({
  organizationId,
  invitationId,
  requestingUserId,
  ipAddress = null,
  userAgent = null,
  prismaClient = prisma,
  now = new Date(),
}) {
  return prismaClient.$transaction(async (tx) => {
    await requireOrganizationAdmin(tx, organizationId, requestingUserId);

    const invitation = await tx.organizationInvitation.findFirst({
      where: {
        id: invitationId,
        organizationId,
        acceptedAt: null,
        revokedAt: null,
      },
    });

    if (!invitation) {
      throw invitationError(
        "An active invitation with that ID was not found.",
        404
      );
    }

    if (invitation.expiresAt <= now) {
      throw invitationError("This invitation has already expired.", 409);
    }

    await tx.organizationInvitation.update({
      where: { id: invitation.id },
      data: { revokedAt: now },
    });

    await createAuditLog({
      organizationId,
      workspaceId: invitation.workspaceId,
      userId: requestingUserId,
      action: "ORGANIZATION_INVITATION_REVOKED",
      resource: "OrganizationInvitation",
      resourceId: invitation.id,
      metadata: { email: invitation.email },
      ipAddress,
      userAgent,
      prismaClient: tx,
    });

    return { revoked: true, invitationId: invitation.id };
  }, { isolationLevel: "Serializable" });
}

export async function acceptOrganizationInvitation({
  token,
  firstName,
  lastName,
  password,
  authenticatedUserId = null,
  prismaClient = prisma,
  now = new Date(),
}) {
  if (
    typeof token !== "string" ||
    token.length < 32 ||
    token.length > 256
  ) {
    throw invitationError("A valid invitation token is required.");
  }

  const tokenHash = hashToken(token);

  return prismaClient.$transaction(async (tx) => {
    const invitation = await tx.organizationInvitation.findUnique({
      where: { tokenHash },
      include: {
        organization: true,
        workspace: true,
        role: {
          include: {
            permissions: {
              include: { permission: true },
            },
          },
        },
      },
    });

    if (!invitation) {
      throw invitationError("This invitation is invalid.", 404);
    }

    if (invitation.revokedAt) {
      throw invitationError("This invitation has been revoked.", 410);
    }

    if (invitation.acceptedAt) {
      throw invitationError("This invitation has already been accepted.", 409);
    }

    if (invitation.expiresAt <= now) {
      throw invitationError("This invitation has expired.", 410);
    }

    if (!invitation.organization.isActive) {
      throw invitationError("This organisation is unavailable.", 410);
    }

    if (
      invitation.role.name === "Organization Admin" ||
      invitation.role.name === "platform_admin" ||
      invitation.role.permissions.some(
        (entry) => entry.permission?.name === "platform:manage"
      )
    ) {
      throw invitationError("This invitation contains a protected role.", 403);
    }

    if (
      invitation.workspaceId &&
      (!invitation.workspace || !invitation.workspace.isActive)
    ) {
      throw invitationError("The invited workspace is unavailable.", 410);
    }

    let user;

    if (authenticatedUserId) {
      user = await tx.user.findUnique({
        where: { id: authenticatedUserId },
      });

      if (!user || !user.isActive) {
        throw invitationError("The authenticated account is unavailable.", 403);
      }

      if (user.email.toLowerCase() !== invitation.email.toLowerCase()) {
        throw invitationError(
          "Sign in with the email address that received this invitation.",
          403
        );
      }
    } else {
      if (
        typeof firstName !== "string" ||
        !firstName.trim() ||
        typeof lastName !== "string" ||
        !lastName.trim() ||
        typeof password !== "string" ||
        password.length < 8
      ) {
        throw invitationError(
          "First name, last name and a password of at least eight characters are required."
        );
      }

      const existingUser = await tx.user.findUnique({
        where: { email: invitation.email },
        select: { id: true },
      });

      if (existingUser) {
        throw invitationError(
          "An account already exists for this email. Sign in before accepting the invitation.",
          409
        );
      }

      const passwordHash = await hashPassword(password);

      user = await tx.user.create({
        data: {
          email: invitation.email,
          firstName: firstName.trim(),
          lastName: lastName.trim(),
          passwordHash,
        },
      });
    }

    await tx.organizationMember.upsert({
      where: {
        organizationId_userId: {
          organizationId: invitation.organizationId,
          userId: user.id,
        },
      },
      create: {
        organizationId: invitation.organizationId,
        userId: user.id,
      },
      update: {},
    });

    if (invitation.workspaceId) {
      await tx.workspaceMember.upsert({
        where: {
          workspaceId_userId: {
            workspaceId: invitation.workspaceId,
            userId: user.id,
          },
        },
        create: {
          workspaceId: invitation.workspaceId,
          userId: user.id,
        },
        update: {},
      });
    } else {
      const activeWorkspaces = await tx.workspace.findMany({
        where: {
          organizationId: invitation.organizationId,
          isActive: true,
        },
        select: { id: true },
      });

      if (activeWorkspaces.length > 0) {
        await tx.workspaceMember.createMany({
          data: activeWorkspaces.map((workspace) => ({
            workspaceId: workspace.id,
            userId: user.id,
          })),
          skipDuplicates: true,
        });
      }
    }

    const existingAssignment = await tx.userRole.findFirst({
      where: {
        userId: user.id,
        roleId: invitation.roleId,
        organizationId: invitation.organizationId,
        workspaceId: invitation.workspaceId,
      },
      select: { id: true },
    });

    if (!existingAssignment) {
      await tx.userRole.create({
        data: {
          userId: user.id,
          roleId: invitation.roleId,
          organizationId: invitation.organizationId,
          workspaceId: invitation.workspaceId,
          isOrganizationAdmin: false,
        },
      });
    }

    await tx.organizationInvitation.update({
      where: { id: invitation.id },
      data: { acceptedAt: now },
    });

    await createAuditLog({
      organizationId: invitation.organizationId,
      workspaceId: invitation.workspaceId,
      userId: user.id,
      action: "ORGANIZATION_INVITATION_ACCEPTED",
      resource: "OrganizationInvitation",
      resourceId: invitation.id,
      metadata: {
        email: invitation.email,
        roleId: invitation.roleId,
        roleName: invitation.role.name,
        workspaceId: invitation.workspaceId,
      },
      prismaClient: tx,
    });

    return {
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
      },
      organization: {
        id: invitation.organization.id,
        name: invitation.organization.name,
      },
      workspace: invitation.workspace
        ? {
            id: invitation.workspace.id,
            name: invitation.workspace.name,
          }
        : null,
      role: {
        id: invitation.role.id,
        name: invitation.role.name,
      },
    };
  }, { isolationLevel: "Serializable" });
}
