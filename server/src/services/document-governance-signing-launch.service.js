import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { prisma } from "../lib/prisma.js";
import { downloadStoredObjectToFile } from "./storage.service.js";
import { createSigningEnvelope } from "./signing-envelope.service.js";
import { createSigningInvitation } from "./signing-invitation.service.js";
import {
  assertActorContractSignerEligibility,
} from "./actor-contract-signing-authority.service.js";

const MAX_SIGNATORIES = 20;
const MAX_SIGNING_DOCUMENT_BYTES = 100 * 1024 * 1024;
const ACTOR_CONTRACT_PROFILE = "ACTOR_CONTRACT";

export class DocumentGovernanceSigningLaunchError extends Error {
  constructor(code, message, statusCode = 400) {
    super(message);
    this.name = "DocumentGovernanceSigningLaunchError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function fail(code, message, statusCode = 400) {
  throw new DocumentGovernanceSigningLaunchError(code, message, statusCode);
}

function normaliseEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function validateSignatories(participants) {
  if (!Array.isArray(participants) ||
      participants.length < 1 ||
      participants.length > MAX_SIGNATORIES) {
    fail("INVALID_SIGNATORIES", "Supply between 1 and 20 legal signatories.");
  }

  const seen = new Set();

  return participants.map((participant, index) => {
    const name = typeof participant?.name === "string"
      ? participant.name.trim()
      : "";
    const email = normaliseEmail(participant?.email);

    if (!name || name.length > 160) {
      fail("INVALID_SIGNATORY_NAME", `Signatory ${index + 1} has an invalid name.`);
    }

    if (
      !email ||
      email.length > 320 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ) {
      fail("INVALID_SIGNATORY_EMAIL", `Signatory ${index + 1} has an invalid email.`);
    }

    if (seen.has(email)) {
      fail("DUPLICATE_SIGNATORY", "Legal signatory email addresses must be unique.");
    }

    seen.add(email);
    return { name, email };
  });
}

function sameSignatories(existing, expected) {
  if (!Array.isArray(existing) || existing.length !== expected.length) {
    return false;
  }

  const ordered = [...existing].sort(
    (a, b) => a.signingOrder - b.signingOrder,
  );

  return ordered.every((participant, index) =>
    participant.signingOrder === index + 1 &&
    participant.name === expected[index].name &&
    normaliseEmail(participant.email) === expected[index].email
  );
}

function verifyExistingEnvelope(envelope, expected) {
  if (!envelope) {
    fail("SIGNING_ENVELOPE_NOT_FOUND", "The linked signing envelope could not be found.", 409);
  }

  const matches =
    envelope.organizationId === expected.organizationId &&
    envelope.workspaceId === expected.workspaceId &&
    envelope.actorId === expected.actorId &&
    envelope.senderId === expected.senderId &&
    envelope.title === expected.title &&
    envelope.documentSha256 === expected.sha256 &&
    Number(envelope.documentSizeBytes) === expected.sizeBytes &&
    envelope.packageDocumentCount === 1 &&
    sameSignatories(envelope.participants, expected.participants);

  if (!matches) {
    fail(
      "SIGNING_ENVELOPE_MISMATCH",
      "An envelope already exists for this workflow reference, but its details do not match. Manual reconciliation is required.",
      409,
    );
  }

  return envelope;
}

async function findExistingEnvelope(prismaClient, organizationId, externalReference) {
  return prismaClient.signingEnvelope.findFirst({
    where: { organizationId, externalReference },
    include: {
      participants: {
        orderBy: { signingOrder: "asc" },
      },
    },
  });
}

async function prepareActorSignatories({
  prismaClient,
  workflow,
  participants,
  actorEligibilityChecker,
}) {
  if (!workflow.workspaceId || !workflow.actorId) {
    fail(
      "INVALID_ACTOR_WORKFLOW",
      "Actor contracts require an Actor and a workspace.",
      409,
    );
  }

  const resolved = [];

  for (const participant of participants) {
    const user = await prismaClient.user.findFirst({
      where: {
        email: { equals: participant.email, mode: "insensitive" },
        isActive: true,
      },
      select: { id: true },
    });

    if (!user) {
      fail(
        "ACTOR_SIGNATORY_MUST_BE_REGISTERED",
        `Actor contract signatory ${participant.email} must have an active DiraFlow account.`,
        403,
      );
    }

    await actorEligibilityChecker({
      actorId: workflow.actorId,
      organizationId: workflow.organizationId,
      workspaceId: workflow.workspaceId,
      signerUserId: user.id,
      prismaClient,
    });

    resolved.push({ ...participant, userId: user.id });
  }

  return resolved;
}

function verifyActorParticipantUsers(envelope, expectedParticipants) {
  const ordered = [...envelope.participants].sort(
    (a, b) => a.signingOrder - b.signingOrder,
  );

  for (let index = 0; index < expectedParticipants.length; index += 1) {
    if (ordered[index]?.userId !== expectedParticipants[index].userId) {
      fail(
        "ACTOR_SIGNATORY_IDENTITY_MISMATCH",
        "An Actor contract participant did not resolve to the verified eligible user.",
        409,
      );
    }
  }
}

async function linkEnvelopeToWorkflow({
  prismaClient,
  workflowId,
  envelope,
  actorUserId,
  version,
}) {
  return prismaClient.$transaction(async (tx) => {
    const current = await tx.documentGovernanceWorkflow.findUnique({
      where: { id: workflowId },
      select: {
        id: true,
        status: true,
        legalSigningEnvelopeId: true,
      },
    });

    if (!current) {
      fail("WORKFLOW_NOT_FOUND", "The document governance workflow no longer exists.", 404);
    }

    if (current.status !== "APPROVED" && current.status !== "LEGAL_SIGNING") {
      fail(
        "WORKFLOW_NOT_APPROVED",
        "Only an internally approved workflow can enter legal signing.",
        409,
      );
    }

    if (
      current.legalSigningEnvelopeId &&
      current.legalSigningEnvelopeId !== envelope.id
    ) {
      fail(
        "WORKFLOW_ALREADY_LINKED",
        "This workflow is already linked to a different signing envelope.",
        409,
      );
    }

    if (current.legalSigningEnvelopeId === envelope.id) {
      return { linked: false };
    }

    const update = await tx.documentGovernanceWorkflow.updateMany({
      where: {
        id: workflowId,
        status: "APPROVED",
        legalSigningEnvelopeId: null,
      },
      data: {
        legalSigningEnvelopeId: envelope.id,
        status: "LEGAL_SIGNING",
      },
    });

    if (update.count !== 1) {
      const latest = await tx.documentGovernanceWorkflow.findUnique({
        where: { id: workflowId },
        select: { status: true, legalSigningEnvelopeId: true },
      });

      if (latest?.legalSigningEnvelopeId === envelope.id) {
        return { linked: false };
      }

      fail(
        "WORKFLOW_LINK_CONFLICT",
        "The workflow changed while legal signing was being launched. Retry after checking its current state.",
        409,
      );
    }

    await tx.documentGovernanceEvent.create({
      data: {
        workflowId,
        actorUserId,
        eventType: "LEGAL_SIGNING_LAUNCHED",
        metadata: {
          envelopeId: envelope.id,
          externalReference: envelope.externalReference,
          documentVersionId: version.id,
          documentSha256: version.sha256,
        },
      },
    });

    return { linked: true };
  }, {
    isolationLevel: "Serializable",
  });
}

async function ensureFirstGeneralInvitation({
  prismaClient,
  envelope,
  invitationCreator,
  organizationId,
  invitedById,
}) {
  const firstParticipant = [...envelope.participants].sort(
    (a, b) => a.signingOrder - b.signingOrder,
  )[0];

  if (!firstParticipant) {
    fail("SIGNING_PARTICIPANT_MISSING", "The signing envelope has no legal signatories.", 409);
  }

  const activeInvitation = await prismaClient.signingInvitation.findFirst({
    where: {
      participantId: firstParticipant.id,
      usedAt: null,
      revokedAt: null,
      expiresAt: { gt: new Date() },
    },
    select: { id: true },
  });

  if (activeInvitation) {
    return { invitationCreated: false, invitationAlreadyActive: true };
  }

  const result = await invitationCreator({
    organizationId,
    envelopeId: envelope.id,
    invitedById,
    prismaClient,
  });

  return {
    invitationCreated: true,
    invitationAlreadyActive: false,
    invitation: result,
  };
}

export async function launchDocumentGovernanceLegalSigning({
  workflowId,
  participants,
  prismaClient = prisma,
  storageClient = { downloadStoredObjectToFile },
  signingEnvelopeCreator = createSigningEnvelope,
  invitationCreator = createSigningInvitation,
  actorEligibilityChecker = assertActorContractSignerEligibility,
  tempDirectory = os.tmpdir(),
  removeTemporaryDirectory = rm,
  cleanupErrorReporter = (error) => {
    console.error(
      "Document governance signing temporary-directory cleanup failed.",
      error?.code || error?.name || "UNKNOWN",
    );
  },
}) {
  if (typeof workflowId !== "string" || !workflowId.trim()) {
    fail("INVALID_WORKFLOW_ID", "A workflow ID is required.");
  }

  const signatories = validateSignatories(participants);

  const workflow = await prismaClient.documentGovernanceWorkflow.findUnique({
    where: { id: workflowId },
    include: {
      versions: {
        where: { isApprovalCopy: true },
        orderBy: { versionNumber: "desc" },
        take: 1,
      },
      createdBy: {
        select: { id: true, isActive: true },
      },
    },
  });

  if (!workflow) {
    fail("WORKFLOW_NOT_FOUND", "The document governance workflow was not found.", 404);
  }

  if (workflow.status !== "APPROVED" && workflow.status !== "LEGAL_SIGNING") {
    fail(
      "WORKFLOW_NOT_APPROVED",
      "Internal approval must be complete before legal signing can begin.",
      409,
    );
  }

  if (!workflow.createdBy?.isActive) {
    fail("WORKFLOW_CREATOR_INACTIVE", "The workflow creator is not an active user.", 409);
  }

  const organizationMembership = await prismaClient.organizationMember.findFirst({
    where: {
      userId: workflow.createdById,
      organizationId: workflow.organizationId,
    },
    select: { id: true },
  });

  if (!organizationMembership) {
    fail(
      "WORKFLOW_CREATOR_NOT_ORGANIZATION_MEMBER",
      "The workflow creator is no longer a member of the organisation.",
      403,
    );
  }

  if (workflow.workspaceId) {
    const workspaceMembership = await prismaClient.workspaceMember.findFirst({
      where: {
        userId: workflow.createdById,
        workspaceId: workflow.workspaceId,
      },
      select: { id: true },
    });

    if (!workspaceMembership) {
      fail(
        "WORKFLOW_CREATOR_NOT_WORKSPACE_MEMBER",
        "The workflow creator is no longer a member of the workflow workspace.",
        403,
      );
    }
  }

  const version = workflow.versions?.[0];

  if (!version || !version.isApprovalCopy) {
    fail(
      "APPROVED_DOCUMENT_MISSING",
      "The internally approved PDF copy is missing. Legal signing cannot begin.",
      409,
    );
  }

  const sizeBytes = Number(version.sizeBytes);

  if (
    !Number.isSafeInteger(sizeBytes) ||
    sizeBytes < 5 ||
    sizeBytes > MAX_SIGNING_DOCUMENT_BYTES
  ) {
    fail(
      "APPROVED_DOCUMENT_SIZE_INVALID",
      "The approved PDF does not meet the signing service document-size limit.",
      409,
    );
  }

  if (
    typeof version.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/i.test(version.sha256) ||
    typeof version.storageKey !== "string" ||
    !version.storageKey
  ) {
    fail("APPROVED_DOCUMENT_METADATA_INVALID", "The approved PDF metadata is invalid.", 409);
  }

  const externalReference = `DG-WORKFLOW-${workflow.id}`;

  if (externalReference.length > 160) {
    fail("EXTERNAL_REFERENCE_TOO_LONG", "The workflow reference exceeds the signing limit.");
  }

  const expected = {
    organizationId: workflow.organizationId,
    workspaceId: workflow.workspaceId ?? null,
    actorId: workflow.actorId ?? null,
    senderId: workflow.createdById,
    title: workflow.title,
    sha256: version.sha256.toLowerCase(),
    sizeBytes,
    participants: signatories,
  };

  const isActorContract = workflow.profile === ACTOR_CONTRACT_PROFILE;
  let actorParticipants = signatories;

  if (isActorContract) {
    actorParticipants = await prepareActorSignatories({
      prismaClient,
      workflow,
      participants: signatories,
      actorEligibilityChecker,
    });
  }

  let envelope = await findExistingEnvelope(
    prismaClient,
    workflow.organizationId,
    externalReference,
  );
  let reusedExistingEnvelope = Boolean(envelope);

  if (envelope) {
    verifyExistingEnvelope(envelope, expected);

    if (isActorContract) {
      verifyActorParticipantUsers(envelope, actorParticipants);
    }
  } else {
    if (workflow.legalSigningEnvelopeId) {
      fail(
        "LINKED_ENVELOPE_MISSING",
        "The workflow references an envelope that could not be found. Manual reconciliation is required.",
        409,
      );
    }

    const temporaryFolder = await mkdtemp(
      path.join(tempDirectory, "diraflow-governance-signing-"),
    );
    const temporaryFile = path.join(temporaryFolder, "approved-document.pdf");

    let primaryError = null;

    try {
      await storageClient.downloadStoredObjectToFile({
        key: version.storageKey,
        filePath: temporaryFile,
      });

      const bytes = await readFile(temporaryFile);

      if (
        bytes.length !== sizeBytes ||
        bytes.subarray(0, 5).toString("ascii") !== "%PDF-" ||
        createHash("sha256").update(bytes).digest("hex") !== expected.sha256
      ) {
        fail(
          "APPROVED_DOCUMENT_INTEGRITY_FAILURE",
          "The approved PDF failed its size, PDF signature, or SHA-256 integrity check.",
          409,
        );
      }

      const file = {
        path: temporaryFile,
        originalname: version.filename,
        mimetype: "application/pdf",
        size: bytes.length,
      };

      try {
        envelope = await signingEnvelopeCreator({
          organizationId: workflow.organizationId,
          workspaceId: workflow.workspaceId ?? null,
          senderId: workflow.createdById,
          actorId: workflow.actorId ?? null,
          title: workflow.title,
          description: workflow.description ?? null,
          externalReference,
          file,
          participants: actorParticipants.map(({ name, email }) => ({ name, email })),
          prismaClient,
        });
      } catch (error) {
        if (error?.code !== "P2002") {
          throw error;
        }

        envelope = await findExistingEnvelope(
          prismaClient,
          workflow.organizationId,
          externalReference,
        );

        if (!envelope) {
          throw error;
        }

        reusedExistingEnvelope = true;
        verifyExistingEnvelope(envelope, expected);

        if (isActorContract) {
          verifyActorParticipantUsers(envelope, actorParticipants);
        }
      }
    } catch (error) {
      primaryError = error;
      throw error;
    } finally {
      try {
        await removeTemporaryDirectory(
          temporaryFolder,
          { recursive: true, force: true },
        );
      } catch (cleanupError) {
        if (primaryError) {
          try {
            cleanupErrorReporter(cleanupError);
          } catch {
            // Cleanup reporting must never replace the primary launch error.
          }
        } else {
          fail(
            "TEMPORARY_DIRECTORY_CLEANUP_FAILED",
            "Temporary signing files could not be cleaned up. Manual cleanup is required.",
            500,
          );
        }
      }
    }
  }

  if (!envelope?.id) {
    fail("SIGNING_ENVELOPE_CREATION_FAILED", "The signing service did not return an envelope.", 502);
  }

  if (isActorContract) {
    for (const participant of envelope.participants) {
      const expectedParticipant = actorParticipants[participant.signingOrder - 1];

      if (!expectedParticipant || participant.userId !== expectedParticipant.userId) {
        fail(
          "ACTOR_SIGNATORY_IDENTITY_MISMATCH",
          "An Actor contract signatory did not resolve to the expected eligible account.",
          409,
        );
      }

      await actorEligibilityChecker({
        actorId: workflow.actorId,
        organizationId: workflow.organizationId,
        workspaceId: workflow.workspaceId,
        signerUserId: participant.userId,
        prismaClient,
      });
    }
  }

  await linkEnvelopeToWorkflow({
    prismaClient,
    workflowId,
    envelope,
    actorUserId: workflow.createdById,
    version,
  });

  let invitationResult = null;

  if (!isActorContract) {
    invitationResult = await ensureFirstGeneralInvitation({
      prismaClient,
      envelope,
      invitationCreator,
      organizationId: workflow.organizationId,
      invitedById: workflow.createdById,
    });
  }

  const persistedEnvelope = await prismaClient.signingEnvelope.findUnique({
    where: { id: envelope.id },
    select: { status: true },
  });

  if (!persistedEnvelope?.status) {
    fail(
      "SIGNING_ENVELOPE_STATUS_UNAVAILABLE",
      "The linked signing envelope status could not be confirmed.",
      503,
    );
  }

  return {
    workflowId,
    envelopeId: envelope.id,
    externalReference,
    status: persistedEnvelope.status,
    reusedExistingEnvelope,
    actorContract: isActorContract,
    invitation: invitationResult,
  };
}


