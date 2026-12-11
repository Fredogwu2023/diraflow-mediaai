import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import path from "node:path";
import { prisma } from "../lib/prisma.js";
import {
  uploadStoredFile,
  deleteStoredObject,
  verifyStoredObject,
} from "./storage.service.js";

const MAX_DOCUMENT_BYTES = 100 * 1024 * 1024;
const MAX_DOCUMENTS = 10;
const MAX_PACKAGE_BYTES = 500 * 1024 * 1024;
const MAX_PARTICIPANTS = 20;

function cleanText(value, maxLength) {
  return typeof value === "string"
    ? value.trim().slice(0, maxLength)
    : "";
}

function safeFilename(value) {
  return path.basename(value || "agreement.pdf")
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, "_")
    .slice(0, 200);
}

function normaliseEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

async function assertPdfSignature(filePath) {
  const input = createReadStream(filePath, { start: 0, end: 4 });
  let header = Buffer.alloc(0);

  for await (const chunk of input) {
    header = Buffer.concat([header, chunk]);
  }

  if (header.length !== 5 || header.toString("ascii") !== "%PDF-") {
    throw new Error("The uploaded file does not contain a valid PDF signature.");
  }
}

function validateParticipants(input) {
  if (!Array.isArray(input) || input.length < 1 || input.length > MAX_PARTICIPANTS) {
    throw new Error(`Provide between 1 and ${MAX_PARTICIPANTS} signatories.`);
  }

  const seenEmails = new Set();

  return input.map((participant, index) => {
    const name = cleanText(participant?.name, 160);
    const email = normaliseEmail(participant?.email);
    const signingOrder = index + 1;

    if (!name) {
      throw new Error(`Signatory ${index + 1} requires a name.`);
    }

    if (
      !email ||
      email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ) {
      throw new Error(`Signatory ${index + 1} has an invalid email address.`);
    }

    if (seenEmails.has(email)) {
      throw new Error("Each signatory must have a different email address.");
    }
    seenEmails.add(email);


    return { name, email, signingOrder };
  }).sort((a, b) => a.signingOrder - b.signingOrder);
}

async function calculateSha256(filePath) {
  const hash = createHash("sha256");

  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }

  return hash.digest("hex");
}

async function resolveInternalUser(email, organizationId, workspaceId, db) {
  const user = await db.user.findFirst({
    where: {
      email: { equals: email, mode: "insensitive" },
      isActive: true,
    },
    select: { id: true },
  });

  if (!user) return null;

  const organizationMembership = await db.organizationMember.findFirst({
    where: { userId: user.id, organizationId },
    select: { id: true },
  });

  if (!organizationMembership) return null;

  if (workspaceId) {
    const workspaceMembership = await db.workspaceMember.findFirst({
      where: { userId: user.id, workspaceId },
      select: { id: true },
    });

    if (!workspaceMembership) return null;
  }

  return user.id;
}

export async function createSigningEnvelope({
  organizationId,
  workspaceId = null,
  senderId,
  actorId = null,
  title,
  description = null,
  externalReference = null,
  file = null,
  files = null,
  documentMetadata = [],
  participants,
  prismaClient = prisma,
  storageClient = {
    uploadStoredFile,
    deleteStoredObject,
    verifyStoredObject,
  },
}) {
  if (!organizationId || !senderId) {
    throw new Error("Organisation and sender are required.");
  }

  const inputFiles = Array.isArray(files) && files.length
    ? files
    : file
      ? [file]
      : [];

  if (inputFiles.length < 1 || inputFiles.length > MAX_DOCUMENTS) {
    throw new Error(`Provide between 1 and ${MAX_DOCUMENTS} PDF documents.`);
  }

  const cleanTitle = cleanText(title, 200);
  if (!cleanTitle) {
    throw new Error("An envelope title is required.");
  }

  const cleanExternalReference = cleanText(externalReference, 160) || null;
  const cleanDescription = cleanText(description, 2000) || null;
  const cleanParticipants = validateParticipants(participants);

  if (actorId && !workspaceId) {
    throw new Error("An Actor-linked envelope requires workspace context.");
  }

  if (actorId) {
    const actor = await prismaClient.actor.findFirst({
      where: {
        id: actorId,
        organizationId,
        workspaceId,
        isActive: true,
      },
      select: { id: true },
    });

    if (!actor) {
      throw new Error("The Actor is not active in this organisation and workspace.");
    }
  }

  if (!Array.isArray(documentMetadata)) {
    throw new Error("Document metadata must be an array.");
  }

  let totalBytes = 0;
  const preparedDocuments = [];

  for (const [index, inputFile] of inputFiles.entries()) {
    if (
      !inputFile?.path ||
      !inputFile?.originalname ||
      inputFile.mimetype !== "application/pdf" ||
      !Number.isInteger(inputFile.size) ||
      inputFile.size < 5 ||
      inputFile.size > MAX_DOCUMENT_BYTES
    ) {
      throw new Error(
        `Document ${index + 1} must be a PDF no larger than 100 MB.`
      );
    }

    totalBytes += inputFile.size;

    if (totalBytes > MAX_PACKAGE_BYTES) {
      throw new Error("The combined PDF package must not exceed 500 MB.");
    }

    await assertPdfSignature(inputFile.path);
    const sha256 = await calculateSha256(inputFile.path);
    const metadata = documentMetadata[index] || {};

    preparedDocuments.push({
      file: inputFile,
      filename: safeFilename(inputFile.originalname),
      mimeType: "application/pdf",
      sizeBytes: inputFile.size,
      sha256,
      sortOrder: index,
      title: cleanText(metadata.title, 200) || null,
      description: cleanText(metadata.description, 2000) || null,
      storageKey: `org/${organizationId}/signing/envelopes/${randomUUID()}`,
    });
  }

  const packageManifest = preparedDocuments.map((document) => ({
    sortOrder: document.sortOrder,
    filename: document.filename,
    mimeType: document.mimeType,
    sizeBytes: document.sizeBytes,
    sha256: document.sha256,
    title: document.title,
    description: document.description,
  }));

  const packageSha256 = createHash("sha256")
    .update(JSON.stringify(packageManifest))
    .digest("hex");

  const storedKeys = [];
  let transactionCallbackCompleted = false;

  try {
    for (const document of preparedDocuments) {
      storedKeys.push(document.storageKey);

      await storageClient.uploadStoredFile({
        key: document.storageKey,
        filePath: document.file.path,
        contentType: "application/pdf",
        metadata: {
          sha256: document.sha256,
          packageSha256,
          purpose: "signing-envelope-original",
          organizationid: organizationId,
          sortorder: String(document.sortOrder),
        },
      });

      await storageClient.verifyStoredObject({
        key: document.storageKey,
        expectedSize: document.sizeBytes,
        expectedContentType: "application/pdf",
        expectedChecksum: document.sha256,
      });
    }

    const firstDocument = preparedDocuments[0];
    const reference = `DF-SIGN-${randomUUID().toUpperCase()}`;

    const envelope = await prismaClient.$transaction(async (tx) => {
      const resolvedParticipants = [];

      for (const participant of cleanParticipants) {
        const userId = await resolveInternalUser(
          participant.email,
          organizationId,
          workspaceId,
          tx
        );

        resolvedParticipants.push({
          ...participant,
          userId,
        });
      }

      const created = await tx.signingEnvelope.create({
        data: {
          organizationId,
          workspaceId,
          actorId,
          senderId,
          reference,
          externalReference: cleanExternalReference,
          title: cleanTitle,
          description: cleanDescription,
          status: "DRAFT",

          // Retain legacy single-document fields for existing workflows.
          documentFilename: firstDocument.filename,
          documentMimeType: firstDocument.mimeType,
          documentSizeBytes: BigInt(firstDocument.sizeBytes),
          documentStorageKey: firstDocument.storageKey,
          documentSha256: firstDocument.sha256,

          packageSha256,
          packageDocumentCount: preparedDocuments.length,

          documents: {
            create: preparedDocuments.map((document) => ({
              filename: document.filename,
              mimeType: document.mimeType,
              sizeBytes: BigInt(document.sizeBytes),
              storageKey: document.storageKey,
              sha256: document.sha256,
              sortOrder: document.sortOrder,
              title: document.title,
              description: document.description,
            })),
          },

          participants: {
            create: resolvedParticipants.map((participant) => ({
              userId: participant.userId,
              name: participant.name,
              email: participant.email,
              signingOrder: participant.signingOrder,
              status: "PENDING",
            })),
          },
        },
        include: {
          participants: {
            orderBy: { signingOrder: "asc" },
            select: {
              id: true,
              userId: true,
              name: true,
              email: true,
              signingOrder: true,
              status: true,
            },
          },
          documents: {
            orderBy: { sortOrder: "asc" },
          },
        },
      });

      await tx.signingWorkflowEvent.create({
        data: {
          envelopeId: created.id,
          actorId: senderId,
          eventType: "ENVELOPE_CREATED",
          fromStatus: null,
          toStatus: "DRAFT",
          metadata: {
            documentSha256: firstDocument.sha256,
            packageSha256,
            packageDocumentCount: preparedDocuments.length,
            documents: packageManifest,
            participantCount: resolvedParticipants.length,
            actorLinked: Boolean(actorId),
          },
        },
      });

      transactionCallbackCompleted = true;
      return created;
    });

    return {
      id: envelope.id,
      reference: envelope.reference,
      externalReference: envelope.externalReference,
      title: envelope.title,
      description: envelope.description,
      status: envelope.status,
      documentFilename: envelope.documentFilename,
      documentMimeType: envelope.documentMimeType,
      documentSizeBytes: envelope.documentSizeBytes?.toString?.() ??
        String(firstDocument.sizeBytes),
      documentSha256: envelope.documentSha256 || firstDocument.sha256,
      packageSha256,
      packageDocumentCount: preparedDocuments.length,
      documents: preparedDocuments.map((document) => ({
        filename: document.filename,
        mimeType: document.mimeType,
        sizeBytes: String(document.sizeBytes),
        sha256: document.sha256,
        sortOrder: document.sortOrder,
        title: document.title,
        description: document.description,
      })),
      actorId: envelope.actorId,
      createdAt: envelope.createdAt,
      participants: envelope.participants,
    };
  } catch (error) {
    if (!transactionCallbackCompleted) {
      await Promise.all(
        storedKeys.map(async (key) => {
          await storageClient.deleteStoredObject({ key }).catch((cleanupError) => {
            console.error("Signing document cleanup failed:", cleanupError);
          });
        })
      );
    } else {
      console.error(
        "Signing envelope transaction outcome is uncertain; preserving uploaded documents for reconciliation."
      );
    }

    throw error;
  }
}
