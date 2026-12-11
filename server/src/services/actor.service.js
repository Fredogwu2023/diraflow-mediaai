import { prisma } from "../lib/prisma.js";

function actorError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function cleanText(value, maxLength) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLength);
}

export async function listActors({
  organizationId,
  workspaceId,
  includeInactive = false,
  prismaClient = prisma,
}) {
  return prismaClient.actor.findMany({
    where: {
      organizationId,
      workspaceId,
      ...(includeInactive ? {} : { isActive: true }),
    },
    include: {
      assets: {
        include: {
          mediaAsset: {
            select: {
              id: true,
              originalFilename: true,
              mimeType: true,
              status: true,
            },
          },
        },
        orderBy: { createdAt: "desc" },
      },
      consents: {
        select: {
          id: true,
          status: true,
          signatureVerified: true,
          termsVersion: true,
          signedAt: true,
          expiresAt: true,
          revokedAt: true,
          permitsImageUse: true,
          permitsRecordedVoice: true,
          permitsAiVoiceCloning: true,
          permitsCommercialUse: true,
          evidenceMediaAssetId: true,
        },
        orderBy: { createdAt: "desc" },
      },
    },
    orderBy: { displayName: "asc" },
  });
}

export async function createActor({
  organizationId,
  workspaceId,
  userId,
  displayName,
  description,
  prismaClient = prisma,
}) {
  const name = cleanText(displayName, 160);
  if (!name) throw actorError("Actor display name is required.");

  return prismaClient.actor.create({
    data: {
      organizationId,
      workspaceId,
      createdById: userId,
      displayName: name,
      description: cleanText(description, 2000) || null,
    },
  });
}

export async function updateActor({
  organizationId,
  workspaceId,
  actorId,
  displayName,
  description,
  isActive,
  responsibleManagerId,
  prismaClient = prisma,
}) {
  const data = {};

  if (responsibleManagerId !== undefined) {
    if (responsibleManagerId === null) {
      data.responsibleManagerId = null;
    } else {
      if (
        typeof responsibleManagerId !== "string" ||
        !responsibleManagerId.trim()
      ) {
        throw actorError("A valid Organization Manager must be selected.");
      }

      const manager = await prismaClient.user.findFirst({
        where: {
          id: responsibleManagerId.trim(),
          isActive: true,
          organizationMemberships: {
            some: { organizationId },
          },
          userRoles: {
            some: {
              organizationId,
              role: { name: "Organization Manager" },
              OR: [
                { workspaceId: null },
                { workspaceId },
              ],
            },
          },
        },
        select: { id: true },
      });

      if (!manager) {
        throw actorError(
          "The selected user is not an active Organization Manager in this organisation and workspace.",
          403
        );
      }

      data.responsibleManagerId = manager.id;
    }
  }

  if (displayName !== undefined) {
    const name = cleanText(displayName, 160);
    if (!name) throw actorError("Actor display name is required.");
    data.displayName = name;
  }

  if (description !== undefined) {
    data.description = cleanText(description, 2000) || null;
  }

  if (isActive !== undefined) {
    if (typeof isActive !== "boolean") {
      throw actorError("Actor active status must be true or false.");
    }
    data.isActive = isActive;
  }

  if (!Object.keys(data).length) {
    throw actorError("At least one Actor field must be supplied.");
  }

  const result = await prismaClient.actor.updateMany({
    where: { id: actorId, organizationId, workspaceId },
    data,
  });

  if (result.count !== 1) {
    throw actorError("Actor was not found in this workspace.", 404);
  }

  return prismaClient.actor.findFirst({
    where: { id: actorId, organizationId, workspaceId },
  });
}
