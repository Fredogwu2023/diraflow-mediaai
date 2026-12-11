import { prisma } from "../lib/prisma.js";
import { createAuditLog } from "./audit.service.js";

const mediaAttachmentsInclude = {
  orderBy: [{ role: "asc" }, { sortOrder: "asc" }],
  include: {
    mediaAsset: {
      select: {
        id: true,
        originalFilename: true,
        mimeType: true,
        status: true,
        isAdvertisement: true,
      },
    },
  },
};

function serializeContent(content) {
  if (!content) return content;
  return {
    ...content,
    mediaAttachments: (content.mediaAttachments || []).map((attachment) => ({
      ...attachment,
      assetSizeBytes: attachment.assetSizeBytes?.toString() ?? null,
    })),
  };
}

async function writeContentAudit({
  organizationId,
  workspaceId,
  userId,
  action,
  contentId,
  metadata = null,
  prismaClient = prisma,
}) {
  try {
    await createAuditLog({
      organizationId,
      workspaceId,
      userId,
      action,
      resource: "Content",
      resourceId: contentId,
      metadata,
      prismaClient,
    });
  } catch (error) {
    // Audit logging should not prevent the underlying business
    // operation from succeeding.
    console.error(`Audit log failed for ${action}:`, error);
  }
}

/*
|--------------------------------------------------------------------------
| CREATE CONTENT
|--------------------------------------------------------------------------
*/

export async function createContent({
  organizationId,
  workspaceId,
  createdById,
  title,
  description,
  type,
  body,
}) {
  const content = await prisma.content.create({
    data: {
      organizationId,
      workspaceId,
      createdById,
      title,
      description,
      type,
      body,
      status: "DRAFT",
    },
    include: {
      mediaAssets: {
        select: {
          id: true,
          originalFilename: true,
          mimeType: true,
          status: true,
        },
      },
      mediaAttachments: mediaAttachmentsInclude,
      createdBy: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
        },
      },
    },
  });

  await writeContentAudit({
    organizationId,
    workspaceId,
    userId: createdById,
    action: "CONTENT_CREATED",
    contentId: content.id,
    metadata: {
      title: content.title,
      type: content.type,
      status: content.status,
    },
  });

  return content;
}

/*
|--------------------------------------------------------------------------
| LIST CONTENT
|--------------------------------------------------------------------------
*/

export async function listContent(
  organizationId,
  workspaceId
) {
  const contents = await prisma.content.findMany({
    where: {
      organizationId,
      workspaceId,
    },
    orderBy: {
      createdAt: "desc",
    },
    include: {
      mediaAssets: {
        select: {
          id: true,
          originalFilename: true,
          mimeType: true,
          status: true,
        },
      },
      mediaAttachments: mediaAttachmentsInclude,
      createdBy: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
        },
      },
      reviewedBy: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
        },
      },
      approvedBy: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
        },
      },
    },
  });
  return contents.map(serializeContent);
}

/*
|--------------------------------------------------------------------------
| GET CONTENT BY ID
|--------------------------------------------------------------------------
*/

export async function getContentById(
  organizationId,
  workspaceId,
  contentId,
  prismaClient = prisma
) {
  const content = await prismaClient.content.findFirst({
    where: {
      id: contentId,
      organizationId,
      workspaceId,
    },
    include: {
      mediaAssets: {
        select: {
          id: true,
          originalFilename: true,
          mimeType: true,
          status: true,
        },
      },
      mediaAttachments: mediaAttachmentsInclude,
      createdBy: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
        },
      },
      reviewedBy: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
        },
      },
      approvedBy: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
        },
      },
    },
  });
  return serializeContent(content);
}

/*
|--------------------------------------------------------------------------
| UPDATE CONTENT
|--------------------------------------------------------------------------
|
| Only DRAFT content can be edited.
|--------------------------------------------------------------------------
*/

export async function updateContent(
  organizationId,
  workspaceId,
  contentId,
  data,
  updatedById
) {
  const result = await prisma.content.updateMany({
    where: {
      id: contentId,
      organizationId,
      workspaceId,
      status: "DRAFT",
    },
    data,
  });

  if (result.count === 0) {
    throw new Error(
      "Content not found or is no longer editable"
    );
  }

  const content = await getContentById(
    organizationId,
    workspaceId,
    contentId
  );

  await writeContentAudit({
    organizationId,
    workspaceId,
    userId: updatedById,
    action: "CONTENT_UPDATED",
    contentId,
    metadata: {
      title: content.title,
      type: content.type,
      status: content.status,
    },
  });

  return content;
}

/*
|--------------------------------------------------------------------------
| SUBMIT FOR REVIEW
|--------------------------------------------------------------------------
|
| DRAFT → IN_REVIEW
|--------------------------------------------------------------------------
*/

export async function submitContentForReview(
  organizationId,
  workspaceId,
  contentId,
  submittedById
) {
  const result = await prisma.content.updateMany({
    where: {
      id: contentId,
      organizationId,
      workspaceId,
      status: "DRAFT",
    },
    data: {
      status: "IN_REVIEW",
    },
  });

  if (result.count === 0) {
    throw new Error(
      "Content not found or is not in draft status"
    );
  }

  const content = await getContentById(
    organizationId,
    workspaceId,
    contentId
  );

  await writeContentAudit({
    organizationId,
    workspaceId,
    userId: submittedById,
    action: "CONTENT_SUBMITTED",
    contentId,
    metadata: {
      fromStatus: "DRAFT",
      toStatus: "IN_REVIEW",
    },
  });

  return content;
}

/*
|--------------------------------------------------------------------------
| REVIEW CONTENT
|--------------------------------------------------------------------------
|
| Records reviewer and review timestamp.
|
| IN_REVIEW → IN_REVIEW
|--------------------------------------------------------------------------
*/

export async function reviewContent(
  organizationId,
  workspaceId,
  contentId,
  reviewerId
) {
  const result = await prisma.content.updateMany({
    where: {
      id: contentId,
      organizationId,
      workspaceId,
      status: "IN_REVIEW",
    },
    data: {
      reviewedById: reviewerId,
      reviewedAt: new Date(),
    },
  });

  if (result.count === 0) {
    throw new Error(
      "Content not found or is not currently in review"
    );
  }

  const content = await getContentById(
    organizationId,
    workspaceId,
    contentId
  );

  await writeContentAudit({
    organizationId,
    workspaceId,
    userId: reviewerId,
    action: "CONTENT_REVIEWED",
    contentId,
    metadata: {
      status: content.status,
      reviewedAt: content.reviewedAt,
    },
  });

  return content;
}

/*
|--------------------------------------------------------------------------
| APPROVE CONTENT
|--------------------------------------------------------------------------
|
| IN_REVIEW → APPROVED
|
| Approval requires a completed review.
|--------------------------------------------------------------------------
*/

export async function approveContent(
  organizationId,
  workspaceId,
  contentId,
  approverId
) {
  const result = await prisma.content.updateMany({
    where: {
      id: contentId,
      organizationId,
      workspaceId,
      status: "IN_REVIEW",
      reviewedById: {
        not: null,
      },
    },
    data: {
      status: "APPROVED",
      approvedById: approverId,
      approvedAt: new Date(),
    },
  });

  if (result.count === 0) {
    throw new Error(
      "Content must be reviewed before it can be approved"
    );
  }

  const content = await getContentById(
    organizationId,
    workspaceId,
    contentId
  );

  await writeContentAudit({
    organizationId,
    workspaceId,
    userId: approverId,
    action: "CONTENT_APPROVED",
    contentId,
    metadata: {
      fromStatus: "IN_REVIEW",
      toStatus: "APPROVED",
    },
  });

  return content;
}

/*
|--------------------------------------------------------------------------
| PUBLISH CONTENT
|--------------------------------------------------------------------------
|
| APPROVED → PUBLISHED
|--------------------------------------------------------------------------
*/

export async function publishContent(
  organizationId,
  workspaceId,
  contentId,
  publishedById,
  prismaClient = prisma
) {
  const content = await prismaClient.$transaction(async (tx) => {
    const handoff = await tx.auditLog.findFirst({
      where: {
        organizationId,
        workspaceId,
        resource: "Content",
        resourceId: contentId,
        action: "CONTENT_PRODUCTION_SUBMITTED",
      },
      orderBy: { createdAt: "desc" },
      select: { metadata: true },
    });

    if (handoff) {
      const { projectId, jobId } = handoff.metadata || {};

      const rejectProduction = (message) => {
        const error = new Error(message);
        error.statusCode = 409;
        throw error;
      };

      if (
        typeof projectId !== "string" ||
        typeof jobId !== "string"
      ) {
        rejectProduction(
          "Production output is not ready. The recorded handoff could not be resolved."
        );
      }

      const project = await tx.videoProject.findFirst({
        where: {
          id: projectId,
          organizationId,
          workspaceId,
        },
        select: { id: true },
      });

      if (!project) {
        rejectProduction(
          "Production output is not ready. The production project could not be found."
        );
      }

      const job = await tx.videoRenderJob.findFirst({
        where: {
          id: jobId,
          projectId: project.id,
        },
        select: {
          id: true,
          status: true,
          totalSegments: true,
          completedSegments: true,
          outputStorageKey: true,
          outputSizeBytes: true,
          outputSha256: true,
          outputMediaAssetId: true,
        },
      });

      if (
        !job ||
        job.status !== "COMPLETED" ||
        !Number.isInteger(job.totalSegments) ||
        job.totalSegments <= 0 ||
        job.completedSegments !== job.totalSegments ||
        typeof job.outputStorageKey !== "string" ||
        !job.outputStorageKey ||
        typeof job.outputSizeBytes !== "bigint" ||
        job.outputSizeBytes <= 0n ||
        typeof job.outputSha256 !== "string" ||
        !/^[a-f0-9]{64}$/i.test(job.outputSha256) ||
        typeof job.outputMediaAssetId !== "string"
      ) {
        rejectProduction(
          "Production rendering must finish successfully before this content can be published."
        );
      }

      const asset = await tx.mediaAsset.findFirst({
        where: {
          id: job.outputMediaAssetId,
          organizationId,
          workspaceId,
        },
        select: {
          id: true,
          organizationId: true,
          workspaceId: true,
          status: true,
          mimeType: true,
          storageKey: true,
          sizeBytes: true,
        },
      });

      if (
        !asset ||
        asset.status !== "AVAILABLE" ||
        typeof asset.mimeType !== "string" ||
        !asset.mimeType.toLowerCase().startsWith("video/") ||
        asset.storageKey !== job.outputStorageKey ||
        asset.sizeBytes !== job.outputSizeBytes
      ) {
        rejectProduction(
          "The completed production video is missing or failed its integrity checks."
        );
      }
    }

    const result = await tx.content.updateMany({
      where: {
        id: contentId,
        organizationId,
        workspaceId,
        status: "APPROVED",
      },
      data: {
        status: "PUBLISHED",
        publishedAt: new Date(),
      },
    });

    if (result.count === 0) {
      throw new Error("Only approved content can be published");
    }

    return getContentById(
      organizationId,
      workspaceId,
      contentId,
      tx
    );
  });

  await writeContentAudit({
    organizationId,
    workspaceId,
    userId: publishedById,
    action: "CONTENT_PUBLISHED",
    contentId,
    metadata: {
      fromStatus: "APPROVED",
      toStatus: "PUBLISHED",
      publishedAt: content.publishedAt,
    },
    prismaClient,
  });

  return content;
}

/*
|--------------------------------------------------------------------------
| ARCHIVE CONTENT
|--------------------------------------------------------------------------
|
| Published content cannot be archived through this endpoint.
|--------------------------------------------------------------------------
*/

export async function archiveContent(
  organizationId,
  workspaceId,
  contentId,
  archivedById
) {
  const existing = await getContentById(
    organizationId,
    workspaceId,
    contentId
  );

  if (!existing) {
    throw new Error("Content not found");
  }

  if (existing.status === "PUBLISHED") {
    throw new Error(
      "Published content cannot be archived through this action"
    );
  }

  const result = await prisma.content.updateMany({
    where: {
      id: contentId,
      organizationId,
      workspaceId,
      status: {
        not: "PUBLISHED",
      },
    },
    data: {
      status: "ARCHIVED",
    },
  });

  if (result.count === 0) {
    throw new Error(
      "Content could not be archived"
    );
  }

  const content = await getContentById(
    organizationId,
    workspaceId,
    contentId
  );

  await writeContentAudit({
    organizationId,
    workspaceId,
    userId: archivedById,
    action: "CONTENT_ARCHIVED",
    contentId,
    metadata: {
      fromStatus: existing.status,
      toStatus: "ARCHIVED",
    },
  });

  return content;
}