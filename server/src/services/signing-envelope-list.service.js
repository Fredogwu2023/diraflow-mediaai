import { prisma } from "../lib/prisma.js";

export async function listSigningEnvelopes({
  organizationId,
  workspaceId = null,
  prismaClient = prisma,
}) {
  if (!organizationId) {
    const error = new Error("Organisation context is required.");
    error.statusCode = 400;
    throw error;
  }

  const envelopes = await prismaClient.signingEnvelope.findMany({
    where: {
      organizationId,
      ...(workspaceId ? { workspaceId } : {}),
    },
    orderBy: [
      { createdAt: "desc" },
      { id: "desc" },
    ],
    take: 100,
    select: {
      id: true,
      reference: true,
      externalReference: true,
      title: true,
      description: true,
      status: true,
      documentFilename: true,
      documentSizeBytes: true,
      createdAt: true,
      updatedAt: true,
      finalStorageKey: true,
      finalSha256: true,
      finalisedAt: true,
      participants: {
        orderBy: { signingOrder: "asc" },
        select: {
          id: true,
          name: true,
          email: true,
          signingOrder: true,
          status: true,
          identityVerifiedAt: true,
          signedAt: true,
          deliveries: {
            where: { purpose: "FINAL_DISTRIBUTION" },
            orderBy: { createdAt: "desc" },
            select: {
              id: true,
              status: true,
              queuedAt: true,
              sentAt: true,
              deliveredAt: true,
              failedAt: true,
              bouncedAt: true,
            },
          },
        },
      },
      deliveries: {
        where: { purpose: "FINAL_DISTRIBUTION" },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          status: true,
          recipientName: true,
          recipientEmail: true,
          recipientParticipantId: true,
          purpose: true,
          queuedAt: true,
          sentAt: true,
          deliveredAt: true,
          failedAt: true,
          bouncedAt: true,
        },
      },
      filingRecord: {
        select: {
          status: true,
          filingReference: true,
          filingDestination: true,
          notes: true,
          submittedAt: true,
          filedAt: true,
          evidenceStorageKey: true,
          evidenceSha256: true,
        },
      },
    },
  });

  return envelopes.map((envelope) => {
    const {
      finalStorageKey,
      documentSizeBytes,
      filingRecord,
      ...safeEnvelope
    } = envelope;

    let safeFilingRecord = null;

    if (filingRecord) {
      const {
        evidenceStorageKey,
        evidenceSha256,
        ...filingDetails
      } = filingRecord;

      safeFilingRecord = {
        ...filingDetails,
        evidenceAvailable: Boolean(
          filingDetails.status === "FILED" &&
          evidenceStorageKey &&
          evidenceSha256
        ),
      };
    }

    return {
      ...safeEnvelope,
      filingRecord: safeFilingRecord,
      documentSizeBytes: documentSizeBytes.toString(),
      finalDocumentAvailable: Boolean(
        finalStorageKey &&
        envelope.finalSha256 &&
        envelope.finalisedAt
      ),
    };
  });
}



