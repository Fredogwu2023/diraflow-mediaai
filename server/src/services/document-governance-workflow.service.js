import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import path from "node:path";
import {
  uploadStoredFile,
  deleteStoredObject,
  verifyStoredObject
} from "./storage.service.js";
import { resolveDocumentGovernanceStageApprover } from "./document-governance-template-resolver.service.js";

const MAX_TITLE_LENGTH = 200;
const MAX_SOURCE_FIELD_LENGTH = 120;
const MAX_FILENAME_LENGTH = 255;
const MAX_DOCUMENT_BYTES = 500 * 1024 * 1024;

export class DocumentGovernanceWorkflowError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "DocumentGovernanceWorkflowError";
    this.code = code;
  }
}

function requiredText(value, field, maxLength) {
  if (typeof value !== "string") {
    throw new DocumentGovernanceWorkflowError(
      "INVALID_INPUT",
      `${field} is required.`
    );
  }

  const result = value.trim();

  if (!result || result.length > maxLength) {
    throw new DocumentGovernanceWorkflowError(
      "INVALID_INPUT",
      `${field} is invalid.`
    );
  }

  return result;
}

function cleanFilename(value) {
  return path.basename(value || "document.pdf")
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, "_")
    .slice(0, MAX_FILENAME_LENGTH);
}

async function calculateSha256(filePath) {
  const hash = createHash("sha256");

  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }

  return hash.digest("hex");
}

async function prepareAndStoreSourceDocument({
  document,
  organizationId,
  storageClient
}) {
  if (
    !document?.path ||
    !document?.originalname ||
    document.mimetype !== "application/pdf" ||
    !Number.isSafeInteger(document.size) ||
    document.size < 5 ||
    document.size > MAX_DOCUMENT_BYTES
  ) {
    throw new DocumentGovernanceWorkflowError(
      "INVALID_DOCUMENT",
      "A PDF upload no larger than 500 MB is required."
    );
  }

  const input = createReadStream(document.path, { start: 0, end: 4 });
  let header = Buffer.alloc(0);

  for await (const chunk of input) {
    header = Buffer.concat([header, chunk]);
  }

  if (header.length !== 5 || header.toString("ascii") !== "%PDF-") {
    throw new DocumentGovernanceWorkflowError(
      "INVALID_DOCUMENT",
      "The uploaded file does not contain a valid PDF signature."
    );
  }

  const sha256 = await calculateSha256(document.path);
  const storageKey =
    `org/${organizationId}/document-governance/sources/${randomUUID()}`;

  let uploadAttempted = false;

  try {
    uploadAttempted = true;

    await storageClient.uploadStoredFile({
      key: storageKey,
      filePath: document.path,
      contentType: "application/pdf",
      metadata: {
        sha256,
        purpose: "document-governance-source",
        organizationid: organizationId
      }
    });

    await storageClient.verifyStoredObject({
      key: storageKey,
      expectedSize: document.size,
      expectedContentType: "application/pdf",
      expectedChecksum: sha256
    });

    return {
      filename: cleanFilename(document.originalname),
      mimeType: "application/pdf",
      sizeBytes: document.size,
      storageKey,
      sha256
    };
  } catch (error) {
    if (uploadAttempted) {
      await storageClient.deleteStoredObject({ key: storageKey })
        .catch((cleanupError) => {
          console.error(
            "Document governance source cleanup failed:",
            cleanupError
          );
        });
    }

    throw error;
  }
}
function validateActorCase(profile, actorId, actorCase) {
  if (profile === "GENERAL") {
    if (actorId || actorCase) {
      throw new DocumentGovernanceWorkflowError(
        "INVALID_ACTOR_CASE",
        "General workflows cannot contain Actor case details."
      );
    }

    return null;
  }

  if (profile !== "ACTOR_CONTRACT" || !actorId) {
    throw new DocumentGovernanceWorkflowError(
      "INVALID_ACTOR_CASE",
      "Actor contract workflows require an Actor."
    );
  }

  if (actorCase !== undefined && actorCase !== null &&
      (typeof actorCase !== "object" || Array.isArray(actorCase))) {
    throw new DocumentGovernanceWorkflowError(
      "INVALID_ACTOR_CASE",
      "Actor case details are invalid."
    );
  }

  const details = actorCase ?? {};

  return {
    representativeName: details.representativeName
      ? requiredText(details.representativeName, "Representative name", 200)
      : null,
    representativeEmail: details.representativeEmail
      ? requiredText(details.representativeEmail, "Representative email", 254)
      : null,
    representativeRelationship: details.representativeRelationship
      ? requiredText(
          details.representativeRelationship,
          "Representative relationship",
          200
        )
      : null,
    productionRightsScope: details.productionRightsScope
      ? requiredText(details.productionRightsScope, "Production rights scope", 2000)
      : null,
    assetPreservationRequirements: details.assetPreservationRequirements
      ? requiredText(
          details.assetPreservationRequirements,
          "Asset preservation requirements",
          2000
        )
      : null,
    actorApprovalRequired: true
  };
}

export async function createDocumentGovernanceWorkflow({
  organizationId,
  workspaceId = null,
  createdById,
  templateVersionId,
  title,
  description = null,
  sourceModule,
  sourceRecordType,
  sourceRecordId,
  document,
  actorId = null,
  actorCase = null,
  prismaClient,
  storageClient = {
    uploadStoredFile,
    deleteStoredObject,
    verifyStoredObject
  },
  approverResolver = resolveDocumentGovernanceStageApprover,
  maxTransactionRetries = 3
}) {
  if (!prismaClient) {
    throw new DocumentGovernanceWorkflowError(
      "DATABASE_REQUIRED",
      "A database client is required."
    );
  }

  organizationId = requiredText(organizationId, "Organisation ID", 128);
  createdById = requiredText(createdById, "Creator ID", 128);
  templateVersionId = requiredText(
    templateVersionId,
    "Template version ID",
    128
  );

  if (workspaceId !== null) {
    workspaceId = requiredText(workspaceId, "Workspace ID", 128);
  }

  if (actorId !== null) {
    actorId = requiredText(actorId, "Actor ID", 128);
  }

  title = requiredText(title, "Workflow title", MAX_TITLE_LENGTH);
  sourceModule = requiredText(
    sourceModule,
    "Source module",
    MAX_SOURCE_FIELD_LENGTH
  );
  sourceRecordType = requiredText(
    sourceRecordType,
    "Source record type",
    MAX_SOURCE_FIELD_LENGTH
  );
  sourceRecordId = requiredText(
    sourceRecordId,
    "Source record ID",
    128
  );

  if (
    description !== null &&
    (typeof description !== "string" || description.length > 2000)
  ) {
    throw new DocumentGovernanceWorkflowError(
      "INVALID_INPUT",
      "Workflow description is invalid."
    );
  }

  if (
    !storageClient ||
    typeof storageClient.uploadStoredFile !== "function" ||
    typeof storageClient.verifyStoredObject !== "function" ||
    typeof storageClient.deleteStoredObject !== "function"
  ) {
    throw new DocumentGovernanceWorkflowError(
      "STORAGE_REQUIRED",
      "Document storage services are required."
    );
  }

  if (typeof approverResolver !== "function") {
    throw new DocumentGovernanceWorkflowError(
      "INVALID_APPROVER_RESOLVER",
      "An approver resolver function is required."
    );
  }

  const sourceDocument = await prepareAndStoreSourceDocument({
    document,
    organizationId,
    storageClient
  });

  const attempts = Math.max(1, Math.min(Number(maxTransactionRetries) || 3, 3));

  try {
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await prismaClient.$transaction(async (tx) => {
        const organization = await tx.organization.findUnique({
          where: { id: organizationId },
          select: { id: true, isActive: true }
        });

        if (!organization?.isActive) {
          throw new DocumentGovernanceWorkflowError(
            "ORGANIZATION_UNAVAILABLE",
            "The organisation is unavailable."
          );
        }

        const creator = await tx.user.findUnique({
          where: { id: createdById },
          select: { id: true, isActive: true }
        });

        if (!creator?.isActive) {
          throw new DocumentGovernanceWorkflowError(
            "CREATOR_UNAVAILABLE",
            "The workflow creator is unavailable."
          );
        }

        const organizationMembership = await tx.organizationMember.findFirst({
          where: { organizationId, userId: createdById },
          select: { id: true }
        });

        if (!organizationMembership) {
          throw new DocumentGovernanceWorkflowError(
            "CREATOR_NOT_ORGANIZATION_MEMBER",
            "The creator is not a member of this organisation."
          );
        }

        if (workspaceId) {
          const workspace = await tx.workspace.findUnique({
            where: { id: workspaceId },
            select: { id: true, organizationId: true, isActive: true }
          });

          if (
            !workspace?.isActive ||
            workspace.organizationId !== organizationId
          ) {
            throw new DocumentGovernanceWorkflowError(
              "WORKSPACE_UNAVAILABLE",
              "The target workspace is unavailable."
            );
          }

          const workspaceMembership = await tx.workspaceMember.findFirst({
            where: { workspaceId, userId: createdById },
            select: { id: true }
          });

          if (!workspaceMembership) {
            throw new DocumentGovernanceWorkflowError(
              "CREATOR_NOT_WORKSPACE_MEMBER",
              "The creator is not a member of the target workspace."
            );
          }
        }

        const templateVersion =
          await tx.documentGovernanceTemplateVersion.findUnique({
            where: { id: templateVersionId },
            include: {
              template: {
                select: {
                  id: true,
                  organizationId: true,
                  profile: true,
                  isActive: true
                }
              },
              stages: {
                orderBy: { stageOrder: "asc" },
                select: {
                  id: true,
                  stageOrder: true,
                  name: true,
                  approverRoleId: true,
                  approverScope: true
                }
              }
            }
          });

        if (
          !templateVersion ||
          templateVersion.template.organizationId !== organizationId ||
          !templateVersion.template.isActive
        ) {
          throw new DocumentGovernanceWorkflowError(
            "TEMPLATE_UNAVAILABLE",
            "The selected template version is unavailable."
          );
        }

        if (
          !Array.isArray(templateVersion.stages) ||
          templateVersion.stages.length === 0
        ) {
          throw new DocumentGovernanceWorkflowError(
            "TEMPLATE_HAS_NO_STAGES",
            "The selected template version has no approval stages."
          );
        }

        const profile = templateVersion.template.profile;
        const actorCaseData = validateActorCase(profile, actorId, actorCase);

        if (
          (profile === "ACTOR_CONTRACT" && !actorId) ||
          (profile === "GENERAL" && actorId)
        ) {
          throw new DocumentGovernanceWorkflowError(
            "PROFILE_MISMATCH",
            "The Actor details do not match the selected template profile."
          );
        }

        if (profile === "ACTOR_CONTRACT") {
          const actor = await tx.actor.findUnique({
            where: { id: actorId },
            select: {
              id: true,
              organizationId: true,
              workspaceId: true,
              isActive: true
            }
          });

          if (
            !actor?.isActive ||
            actor.organizationId !== organizationId ||
            actor.workspaceId !== workspaceId
          ) {
            throw new DocumentGovernanceWorkflowError(
              "ACTOR_UNAVAILABLE",
              "The Actor is not active in the target organisation and workspace."
            );
          }
        }

        const resolvedStages = [];

        for (let index = 0; index < templateVersion.stages.length; index += 1) {
          const stage = templateVersion.stages[index];

          if (stage.stageOrder !== index + 1) {
            throw new DocumentGovernanceWorkflowError(
              "INVALID_TEMPLATE_ORDER",
              "Template stages must have contiguous ordering."
            );
          }

          const resolved = await approverResolver({
            organizationId,
            workspaceId,
            stage,
            prismaClient: tx
          });

          resolvedStages.push({
            stageOrder: stage.stageOrder,
            name: stage.name,
            assignedUserId: resolved.userId
          });
        }

        const now = new Date();
        const reference = `DG-${randomUUID()}`;

        const created = await tx.documentGovernanceWorkflow.create({
          data: {
            organizationId,
            workspaceId,
            actorId: profile === "ACTOR_CONTRACT" ? actorId : null,
            createdById,
            templateVersionId,
            reference,
            title,
            description,
            sourceModule,
            sourceRecordType,
            sourceRecordId,
            profile,
            status: "IN_REVIEW",
            currentStageOrder: 1,
            stages: {
              create: resolvedStages.map((stage, index) => ({
                ...stage,
                status: index === 0 ? "ACTIVE" : "PENDING",
                activatedAt: index === 0 ? now : null
              }))
            },
            versions: {
              create: {
                versionNumber: 1,
                filename: sourceDocument.filename,
                mimeType: sourceDocument.mimeType,
                sizeBytes: BigInt(sourceDocument.sizeBytes),
                storageKey: sourceDocument.storageKey,
                sha256: sourceDocument.sha256,
                isApprovalCopy: false,
                createdById
              }
            },
            events: {
              create: {
                actorUserId: createdById,
                eventType: "WORKFLOW_CREATED",
                metadata: {
                  reference,
                  profile,
                  templateVersionId,
                  initialDocumentVersion: 1,
                  stageCount: resolvedStages.length
                }
              }
            },
            ...(actorCaseData
              ? { actorCase: { create: actorCaseData } }
              : {})
          },
          select: {
            id: true,
            reference: true,
            organizationId: true,
            workspaceId: true,
            actorId: true,
            templateVersionId: true,
            profile: true,
            status: true,
            currentStageOrder: true,
            createdAt: true,
            stages: {
              orderBy: { stageOrder: "asc" },
              select: {
                id: true,
                stageOrder: true,
                name: true,
                assignedUserId: true,
                status: true
              }
            },
            versions: {
              select: {
                id: true,
                versionNumber: true,
                filename: true,
                mimeType: true,
                sizeBytes: true,
                sha256: true,
                isApprovalCopy: true
              }
            }
          }
        });

        return created;
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      if (error?.code === "P2034" && attempt < attempts) {
        continue;
      }

      throw error;
    }
    }

    throw new DocumentGovernanceWorkflowError(
      "TRANSACTION_RETRIES_EXHAUSTED",
      "The workflow could not be created after retrying."
    );
  } catch (error) {
    await storageClient.deleteStoredObject({
      key: sourceDocument.storageKey
    }).catch((cleanupError) => {
      console.error(
        "Document governance source cleanup failed:",
        cleanupError
      );
    });

    throw error;
  }
}

