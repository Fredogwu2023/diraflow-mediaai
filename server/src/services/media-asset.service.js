import { prisma } from "../lib/prisma.js";

function assetError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

export async function setMediaAssetAdvertisement({
  assetId,
  isAdvertisement,
  organizationId,
  workspaceId,
  prismaClient = prisma,
}) {
  if (
    typeof assetId !== "string" ||
    !assetId.trim() ||
    typeof isAdvertisement !== "boolean"
  ) {
    throw assetError("A valid asset ID and advertisement value are required.", 400);
  }

  if (!organizationId || !workspaceId) {
    throw assetError("Validated organisation and workspace context is required.", 403);
  }

  const where = { id: assetId, organizationId, workspaceId };
  const asset = await prismaClient.mediaAsset.findFirst({
    where,
    select: {
      id: true,
      organizationId: true,
      workspaceId: true,
      originalFilename: true,
      mimeType: true,
      sizeBytes: true,
      status: true,
      isAdvertisement: true,
      content: {
        select: {
          organizationId: true,
          workspaceId: true,
          status: true,
        },
      },
    },
  });

  if (!asset) {
    throw assetError("Video asset was not found in this workspace.", 404);
  }

  if (!asset.mimeType?.toLowerCase().startsWith("video/")) {
    throw assetError("Only video assets can be classified as advertisements.", 400);
  }

  if (
    isAdvertisement &&
    (
      asset.status !== "AVAILABLE" ||
      asset.content?.status !== "APPROVED" ||
      asset.content?.organizationId !== organizationId ||
      asset.content?.workspaceId !== workspaceId
    )
  ) {
    throw assetError(
      "Only available videos attached to approved content in this workspace can be marked as advertisements.",
      400
    );
  }

  const currentValue = asset.isAdvertisement === true;
  if (currentValue === isAdvertisement) {
    return { ...asset, isAdvertisement: currentValue };
  }

  const updateWhere = {
    ...where,
    mimeType: asset.mimeType,
    status: asset.status,
    isAdvertisement: currentValue,
    ...(isAdvertisement
      ? {
          status: "AVAILABLE",
          content: {
            is: {
              organizationId,
              workspaceId,
              status: "APPROVED",
            },
          },
        }
      : {}),
  };
  const updated = await prismaClient.mediaAsset.updateMany({
    where: updateWhere,
    data: { isAdvertisement },
  });

  if (updated.count !== 1) {
    throw assetError("The asset changed while its advertisement status was being updated.", 409);
  }

  return { ...asset, isAdvertisement };
}
