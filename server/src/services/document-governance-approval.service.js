import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import {
  downloadStoredObjectToFile,
  uploadStoredBuffer,
  verifyStoredObject,
  deleteStoredObject
} from "./storage.service.js";
import { sendOrganizationEmail } from "./organization-email.service.js";

const MAX_SIGNATURE_BYTES = 2 * 1024 * 1024;
const MAX_REASON_LENGTH = 2000;
const MAX_TRANSACTION_RETRIES = 3;

export class DocumentGovernanceApprovalError extends Error {
  constructor(code, message, statusCode = 400) {
    super(message);
    this.name = "DocumentGovernanceApprovalError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function fail(code, message, statusCode = 400) {
  throw new DocumentGovernanceApprovalError(code, message, statusCode);
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function validatePlacement(placement) {
  if (!placement || typeof placement !== "object") {
    fail("SIGNATURE_PLACEMENT_REQUIRED", "Signature placement is required.");
  }

  const { pageIndex, x, y, width, height } = placement;

  if (
    !Number.isInteger(pageIndex) ||
    pageIndex < 0 ||
    ![x, y, width, height].every(Number.isFinite) ||
    x < 0 || y < 0 ||
    width <= 0 || height <= 0 ||
    x + width > 1 ||
    y + height > 1
  ) {
    fail(
      "INVALID_SIGNATURE_PLACEMENT",
      "Signature placement must use valid page and normalized coordinates."
    );
  }

  return { pageIndex, x, y, width, height };
}

function validateSignatureImage(buffer, mimeType) {
  if (
    !Buffer.isBuffer(buffer) ||
    buffer.length < 8 ||
    buffer.length > MAX_SIGNATURE_BYTES
  ) {
    fail(
      "INVALID_SIGNATURE_IMAGE",
      "The signature image must be a non-empty PNG or JPEG no larger than 2 MB."
    );
  }

  const isPng =
    mimeType === "image/png" &&
    buffer.subarray(0, 8).equals(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
    );

  const isJpeg =
    mimeType === "image/jpeg" &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff;

  if (!isPng && !isJpeg) {
    fail(
      "INVALID_SIGNATURE_IMAGE",
      "The signature image content does not match its PNG or JPEG type."
    );
  }
}

function validateStorageClient(storageClient) {
  const required = [
    "downloadStoredObjectToFile",
    "uploadStoredBuffer",
    "verifyStoredObject",
    "deleteStoredObject"
  ];

  if (
    !storageClient ||
    required.some((method) => typeof storageClient[method] !== "function")
  ) {
    fail("STORAGE_REQUIRED", "All document storage operations are required.");
  }
}

async function loadStage(prismaClient, {
  workflowId,
  stageId,
  organizationId = null,
  workspaceId = null
}) {
  if (Boolean(organizationId) !== Boolean(workspaceId)) {
    fail("INVALID_WORKFLOW_SCOPE", "Organisation and workspace scope must be supplied together.");
  }

  const workflowScope = organizationId && workspaceId
    ? { is: { organizationId, workspaceId } }
    : undefined;

  return prismaClient.documentGovernanceStage.findFirst({
    where: {
      id: stageId,
      workflowId,
      ...(workflowScope ? { workflow: workflowScope } : {})
    },
    include: {
      workflow: {
        include: {
          createdBy: {
            select: { id: true, email: true, isActive: true }
          },
          versions: {
            orderBy: { versionNumber: "desc" },
            take: 1
          }
        }
      }
    }
  });
}

function assertActiveAssignment(stage, userId) {
  if (!stage || !stage.workflow) {
    fail("STAGE_NOT_FOUND", "The approval stage was not found.", 404);
  }

  if (stage.assignedUserId !== userId) {
    fail("NOT_ASSIGNED_APPROVER", "You are not assigned to this approval stage.", 403);
  }

  if (
    stage.status !== "ACTIVE" ||
    stage.workflow.status !== "IN_REVIEW"
  ) {
    fail("STAGE_NOT_ACTIVE", "This approval stage is no longer active.", 409);
  }

  const sourceVersion = stage.workflow.versions?.[0];

  if (!sourceVersion) {
    fail("SOURCE_VERSION_MISSING", "The current document version is unavailable.", 409);
  }

  return sourceVersion;
}

async function createApprovalPdf({
  sourceVersion,
  placement,
  signatureBuffer,
  signatureMimeType,
  storageClient
}) {
  const temporaryDirectory = await mkdtemp(
    path.join(os.tmpdir(), "diraflow-governance-")
  );
  const sourcePath = path.join(temporaryDirectory, "source.pdf");

  try {
    await storageClient.downloadStoredObjectToFile({
      key: sourceVersion.storageKey,
      filePath: sourcePath
    });

    const original = await readFile(sourcePath);

    if (sha256(original) !== sourceVersion.sha256) {
      fail(
        "SOURCE_CHECKSUM_MISMATCH",
        "The source document checksum does not match its recorded version.",
        409
      );
    }

    let pdf;
    try {
      pdf = await PDFDocument.load(original, { updateMetadata: false });
    } catch {
      fail("INVALID_SOURCE_PDF", "The current document is not a readable PDF.");
    }

    const coordinates = validatePlacement(placement);
    const pages = pdf.getPages();

    if (coordinates.pageIndex >= pages.length) {
      fail("INVALID_SIGNATURE_PAGE", "The selected signature page does not exist.");
    }

    let image;
    try {
      image = signatureMimeType === "image/png"
        ? await pdf.embedPng(signatureBuffer)
        : await pdf.embedJpg(signatureBuffer);
    } catch {
      fail("INVALID_SIGNATURE_IMAGE", "The signature image could not be embedded.");
    }

    const page = pages[coordinates.pageIndex];
    const pageSize = page.getSize();

    page.drawImage(image, {
      x: coordinates.x * pageSize.width,
      y: coordinates.y * pageSize.height,
      width: coordinates.width * pageSize.width,
      height: coordinates.height * pageSize.height
    });

    pdf.setSubject("Document governance approval evidence");
    pdf.setKeywords(["DiraFlow", "document governance", "approval copy"]);

    return Buffer.from(await pdf.save());
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

function buildDocumentGovernanceReturnUrl(publicBaseUrl, token) {
  if (!publicBaseUrl) {
    const error = new Error("DOCUMENT_GOVERNANCE_PUBLIC_URL_NOT_CONFIGURED");
    error.code = "DOCUMENT_GOVERNANCE_PUBLIC_URL_NOT_CONFIGURED";
    throw error;
  }

  const base = new URL(publicBaseUrl);

  if (
    base.protocol !== "https:" &&
    base.hostname !== "localhost" &&
    base.hostname !== "127.0.0.1"
  ) {
    throw new Error("DOCUMENT_GOVERNANCE_PUBLIC_URL_MUST_USE_HTTPS");
  }

  base.pathname = `${base.pathname.replace(/\/+$/, "")}/document-governance/return`;
  base.search = "";
  base.hash = "";
  base.searchParams.set("token", token);

  return base.toString();
}

async function deliverRejectionReturn({
  prismaClient,
  documentReturn,
  rawToken,
  organizationId,
  recipientIsActive,
  emailSender,
  publicBaseUrl
}) {
  let status = "FAILED";
  let failureCode = null;

  try {
    if (!recipientIsActive) {
      throw new Error("RETURN_RECIPIENT_INACTIVE");
    }

    const returnUrl = buildDocumentGovernanceReturnUrl(
      publicBaseUrl,
      rawToken
    );

    await emailSender({
      organizationId,
      to: documentReturn.recipientEmail,
      subject: "Your document was returned for correction",
      text: [
        "Your document review journey has been rejected.",
        "You can securely access the submitted document using this link:",
        returnUrl,
        "This link expires in seven days."
      ].join("\n"),
      html: [
        "<p>Your document review journey has been rejected.</p>",
        "<p>You can securely access the submitted document using the link below.</p>",
        `<p><a href="${returnUrl}">Access returned document</a></p>`,
        "<p>This link expires in seven days.</p>"
      ].join("")
    });

    status = "SENT";
  } catch (error) {
    failureCode = error?.code || error?.name || "DELIVERY_FAILED";
  }

  try {
    await prismaClient.$transaction(async (tx) => {
      await tx.documentGovernanceReturn.update({
        where: { id: documentReturn.id },
        data: {
          status,
          ...(status === "SENT" ? { sentAt: new Date() } : {})
        }
      });

      await tx.documentGovernanceReturnEvent.create({
        data: {
          returnId: documentReturn.id,
          eventType: status === "SENT"
            ? "RETURN_EMAIL_SENT"
            : "RETURN_EMAIL_FAILED",
          metadata: failureCode ? { failureCode } : null
        }
      });
    });
  } catch (error) {
    // Rejection is already committed. Do not mask it or expose the token.
    console.error(
      "Document governance return delivery status could not be recorded.",
      error?.code || error?.name || "DATABASE_ERROR"
    );
  }
}
async function recordRejection({
  prismaClient,
  workflowId,
  stageId,
  userId,
  sourceVersion,
  organizationId = null,
  workspaceId = null,
  reason,
  emailSender = sendOrganizationEmail,
  publicBaseUrl = process.env.SIGNING_PUBLIC_URL
}) {
  const attempts = MAX_TRANSACTION_RETRIES;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const committedResult = await prismaClient.$transaction(async (tx) => {
        const currentStage = await loadStage(tx, {
          workflowId,
          stageId,
          organizationId,
          workspaceId
        });
        const currentVersion = assertActiveAssignment(currentStage, userId);

        if (currentVersion.id !== sourceVersion.id) {
          fail("DOCUMENT_VERSION_CHANGED", "The document changed during review. Reload it before deciding.", 409);
        }

        const now = new Date();

        const action = await tx.documentGovernanceAction.create({
          data: {
            stageId,
            sourceVersionId: currentVersion.id,
            sourceDocumentSha256: currentVersion.sha256,
            userId,
            decision: "REJECT",
            reason,
            signedAt: null
          }
        });

        await tx.documentGovernanceStage.update({
          where: { id: stageId },
          data: { status: "REJECTED", completedAt: now }
        });

        await tx.documentGovernanceStage.updateMany({
          where: { workflowId, status: "PENDING" },
          data: { status: "CANCELLED" }
        });

        await tx.documentGovernanceWorkflow.update({
          where: { id: workflowId },
          data: {
            status: "REJECTED",
            rejectedAt: now,
            rejectionReason: reason
          }
        });

        await tx.documentGovernanceEvent.create({
          data: {
            workflowId,
            actorUserId: userId,
            eventType: "APPROVAL_REJECTED",
            metadata: {
              stageId,
              stageOrder: currentStage.stageOrder,
              sourceVersionId: currentVersion.id
            }
          }
        });

        const creator = currentStage.workflow.createdBy;

        const rawToken = randomBytes(32).toString("base64url");
        const linkTokenHash = createHash("sha256")
          .update(rawToken, "utf8")
          .digest("hex");

        const linkExpiresAt = new Date(
          now.getTime() + 7 * 24 * 60 * 60 * 1000
        );

        const documentReturn = await tx.documentGovernanceReturn.create({
          data: {
            workflowId,
            sourceVersionId: currentVersion.id,
            recipientUserId: creator.id,
            recipientEmail: creator.email,
            linkTokenHash,
            linkExpiresAt,
            status: "QUEUED"
          }
        });

        await tx.documentGovernanceReturnEvent.create({
          data: {
            returnId: documentReturn.id,
            eventType: "RETURN_CREATED",
            metadata: {
              workflowId,
              sourceVersionId: currentVersion.id,
              recipientUserId: creator.id
            }
          }
        });

        return {
          action,
          documentReturn,
          rawToken,
          organizationId: currentStage.workflow.organizationId,
          recipientIsActive: creator.isActive
        };
      }, { isolationLevel: "Serializable" });

      await deliverRejectionReturn({
        prismaClient,
        documentReturn: committedResult.documentReturn,
        rawToken: committedResult.rawToken,
        organizationId: committedResult.organizationId,
        recipientIsActive: committedResult.recipientIsActive,
        emailSender,
        publicBaseUrl
      });

      return committedResult.action;
    } catch (error) {
      if (error?.code === "P2034" && attempt < attempts) {
        continue;
      }

      throw error;
    }
  }

  fail(
    "TRANSACTION_RETRIES_EXHAUSTED",
    "The rejection could not be recorded after repeated transaction conflicts.",
    409
  );
}
export async function decideDocumentGovernanceStage({
  workflowId,
  stageId,
  userId,
  decision,
  reason = null,
  signerName = null,
  signerEmail = null,
  signatureKind = null,
  signatureBuffer = null,
  signatureMimeType = null,
  signaturePlacement = null,
  organizationId = null,
  workspaceId = null,
  prismaClient,
  emailSender = sendOrganizationEmail,
  publicBaseUrl = process.env.SIGNING_PUBLIC_URL,
  storageClient = {
    downloadStoredObjectToFile,
    uploadStoredBuffer,
    verifyStoredObject,
    deleteStoredObject
  }
}) {
  if (!prismaClient) {
    fail("DATABASE_REQUIRED", "A database client is required.");
  }

  if (
    !workflowId || !stageId || !userId ||
    typeof workflowId !== "string" ||
    typeof stageId !== "string" ||
    typeof userId !== "string"
  ) {
    fail("INVALID_INPUT", "Workflow, stage and user identifiers are required.");
  }

  if (!["APPROVE_AND_SIGN", "REJECT"].includes(decision)) {
    fail("INVALID_DECISION", "Choose APPROVE_AND_SIGN or REJECT.");
  }

  const initialStage = await loadStage(prismaClient, {
    workflowId,
    stageId,
    organizationId,
    workspaceId
  });
  const sourceVersion = assertActiveAssignment(initialStage, userId);

  if (decision === "REJECT") {
    if (
      typeof reason !== "string" ||
      !reason.trim() ||
      reason.trim().length > MAX_REASON_LENGTH
    ) {
      fail(
        "REJECTION_REASON_REQUIRED",
    `A rejection reason of 1–${MAX_REASON_LENGTH} characters is required.`
      );
    }

    return recordRejection({
      prismaClient,
      workflowId,
      stageId,
      userId,
      sourceVersion,
      organizationId,
      workspaceId,
      reason: reason.trim(),
      emailSender,
      publicBaseUrl
    });
  }

  if (
    typeof signerName !== "string" ||
    !signerName.trim() ||
    signerName.trim().length > 200
  ) {
    fail("SIGNER_NAME_REQUIRED", "The approver's recorded name is required.");
  }

  if (signerEmail !== null && (
    typeof signerEmail !== "string" ||
    signerEmail.length > 320
  )) {
    fail("INVALID_SIGNER_EMAIL", "The signer email is invalid.");
  }

  if (!["DRAWN", "UPLOADED"].includes(signatureKind)) {
    fail("SIGNATURE_KIND_REQUIRED", "Choose a drawn or uploaded signature.");
  }

  validateSignatureImage(signatureBuffer, signatureMimeType);
  const placement = validatePlacement(signaturePlacement);
  validateStorageClient(storageClient);

  const approvalPdf = await createApprovalPdf({
    sourceVersion,
    placement,
    signatureBuffer,
    signatureMimeType,
    storageClient
  });

  const approvalSha256 = sha256(approvalPdf);
  const signatureSha256 = sha256(signatureBuffer);
  const approvalKey =
    `org/${initialStage.workflow.organizationId}/document-governance/approvals/${randomUUID()}`;
  const signatureKey =
    `org/${initialStage.workflow.organizationId}/document-governance/signatures/${randomUUID()}`;

  let approvalUploadAttempted = false;
  let signatureUploadAttempted = false;
  let preserveUploadedObjects = false;

  try {
    signatureUploadAttempted = true;
    await storageClient.uploadStoredBuffer({
      key: signatureKey,
      buffer: signatureBuffer,
      contentType: signatureMimeType,
      metadata: {
        sha256: signatureSha256,
        purpose: "document-governance-signature",
        organizationid: initialStage.workflow.organizationId
      }
    });

    await storageClient.verifyStoredObject({
      key: signatureKey,
      expectedSize: signatureBuffer.length,
      expectedContentType: signatureMimeType,
      expectedChecksum: signatureSha256
    });

    approvalUploadAttempted = true;
    await storageClient.uploadStoredBuffer({
      key: approvalKey,
      buffer: approvalPdf,
      contentType: "application/pdf",
      metadata: {
        sha256: approvalSha256,
        purpose: "document-governance-approval-copy",
        organizationid: initialStage.workflow.organizationId
      }
    });

    await storageClient.verifyStoredObject({
      key: approvalKey,
      expectedSize: approvalPdf.length,
      expectedContentType: "application/pdf",
      expectedChecksum: approvalSha256
    });

    const attempts = MAX_TRANSACTION_RETRIES;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const committedResult = await prismaClient.$transaction(async (tx) => {
          const currentStage = await loadStage(tx, {
          workflowId,
          stageId,
          organizationId,
          workspaceId
        });
          const currentVersion = assertActiveAssignment(currentStage, userId);

          if (currentVersion.id !== sourceVersion.id) {
            fail(
              "DOCUMENT_VERSION_CHANGED",
              "The document changed during review. Reload it before approving.",
              409
            );
          }

          const now = new Date();
          const nextVersionNumber = currentVersion.versionNumber + 1;

          const approvalVersion = await tx.documentGovernanceVersion.create({
            data: {
              workflowId,
              versionNumber: nextVersionNumber,
              filename: currentVersion.filename,
              mimeType: "application/pdf",
              sizeBytes: BigInt(approvalPdf.length),
              storageKey: approvalKey,
              sha256: approvalSha256,
              isApprovalCopy: true,
              createdById: userId
            }
          });

          const action = await tx.documentGovernanceAction.create({
            data: {
              stageId,
              sourceVersionId: currentVersion.id,
              approvalCopyVersionId: approvalVersion.id,
              sourceDocumentSha256: currentVersion.sha256,
              signerName: signerName.trim(),
              signerEmail: signerEmail?.trim() || null,
              signatureImageMimeType: signatureMimeType,
              signatureImageSizeBytes: BigInt(signatureBuffer.length),
              signaturePlacement: placement,
              userId,
              decision: "APPROVE_AND_SIGN",
              signatureKind,
              signatureStorageKey: signatureKey,
              signatureSha256,
              signedAt: now
            }
          });

          await tx.documentGovernanceStage.update({
            where: { id: stageId },
            data: {
              status: "APPROVED",
              completedAt: now
            }
          });

          const nextStage = await tx.documentGovernanceStage.findFirst({
            where: {
              workflowId,
              stageOrder: { gt: currentStage.stageOrder },
              status: "PENDING"
            },
            orderBy: { stageOrder: "asc" }
          });

          if (nextStage) {
            await tx.documentGovernanceStage.update({
              where: { id: nextStage.id },
              data: {
                status: "ACTIVE",
                activatedAt: now
              }
            });

            await tx.documentGovernanceWorkflow.update({
              where: { id: workflowId },
              data: { currentStageOrder: nextStage.stageOrder }
            });
          } else {
            await tx.documentGovernanceWorkflow.update({
              where: { id: workflowId },
              data: {
                status: "APPROVED",
                approvedAt: now
              }
            });
          }

          await tx.documentGovernanceEvent.create({
            data: {
              workflowId,
              actorUserId: userId,
              eventType: nextStage
                ? "APPROVAL_STAGE_COMPLETED"
                : "INTERNAL_APPROVAL_COMPLETED",
              metadata: {
                stageId,
                stageOrder: currentStage.stageOrder,
                sourceVersionId: currentVersion.id,
                approvalVersionId: approvalVersion.id,
                approvalSha256
              }
            }
          });

          return action;
        }, { isolationLevel: "Serializable" });

        return committedResult;
      } catch (error) {
        if (error?.code === "P2034" && attempt < attempts) {
          continue;
        }

        const knownRollback =
          error instanceof DocumentGovernanceApprovalError ||
          ["P2034", "P2002", "P2003", "P2025"].includes(error?.code);

        if (!knownRollback) {
          preserveUploadedObjects = true;
        }

        throw error;
      }
    }

    fail(
      "TRANSACTION_RETRIES_EXHAUSTED",
      "The approval could not be committed after retrying.",
      409
    );
  } catch (error) {
    if (preserveUploadedObjects) {
      console.error(
        "Document governance approval transaction outcome is uncertain; preserving uploaded evidence for reconciliation:",
        { approvalKey, signatureKey, error }
      );
      throw error;
    }

    if (approvalUploadAttempted) {
      await storageClient.deleteStoredObject({ key: approvalKey })
        .catch((cleanupError) => {
          console.error("Governance approval PDF cleanup failed:", cleanupError);
        });
    }

    if (signatureUploadAttempted) {
      await storageClient.deleteStoredObject({ key: signatureKey })
        .catch((cleanupError) => {
          console.error("Governance signature cleanup failed:", cleanupError);
        });
    }

    throw error;
  }
}





