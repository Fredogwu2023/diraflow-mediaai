import { prisma } from "../lib/prisma.js";

export async function listDocumentGovernanceWorkflows({
  organizationId,
  workspaceId,
  prismaClient = prisma,
}) {
  if (!organizationId || !workspaceId) {
    const error = new Error(
      "Organisation and workspace context are required."
    );
    error.statusCode = 400;
    throw error;
  }

  const workflows = await prismaClient.documentGovernanceWorkflow.findMany({
    where: {
      organizationId,
      workspaceId,
    },
    orderBy: [
      { createdAt: "desc" },
      { id: "desc" },
    ],
    take: 100,
    select: {
      id: true,
      reference: true,
      title: true,
      description: true,
      sourceModule: true,
      sourceRecordType: true,
      sourceRecordId: true,
      profile: true,
      status: true,
      currentStageOrder: true,
      approvedAt: true,
      rejectedAt: true,
      rejectionReason: true,
      createdAt: true,
      updatedAt: true,
      createdById: true,
      actorId: true,
      legalSigningEnvelopeId: true,
      stages: {
        orderBy: { stageOrder: "asc" },
        select: {
          id: true,
          stageOrder: true,
          name: true,
          assignedUserId: true,
          status: true,
          activatedAt: true,
          completedAt: true,
          actions: {
            orderBy: { createdAt: "asc" },
            select: {
              id: true,
              userId: true,
              decision: true,
              reason: true,
              signatureKind: true,
              signedAt: true,
              createdAt: true,
            },
          },
        },
      },
      _count: {
        select: {
          versions: true,
          events: true,
        },
      },
    },
  });

  return workflows;
}