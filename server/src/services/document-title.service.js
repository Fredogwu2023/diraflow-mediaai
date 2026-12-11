import path from "node:path";

const DOCUMENT_TYPES = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "text/plain",
]);

function normaliseDocumentName(value) {
  return String(value || "")
    .trim()
    .replace(/\.(pdf|docx|txt)$/i, "")
    .replace(/\s+/g, " ")
    .toLocaleLowerCase("en");
}

export function getDocumentTitle(filename) {
  return path.parse(String(filename || "")).name
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

export function getDocumentDescription(filename, mimeType) {
  const type = {
    "application/pdf": "PDF",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "Word",
    "text/plain": "text",
  }[mimeType];

  return type
    ? `Original ${type} document uploaded as ${filename}.`
    : `Original document uploaded as ${filename}.`;
}

export async function findDuplicateDocument({
  prisma,
  scope,
  title,
  originalFilename,
  excludeMediaAssetId,}) {
  const candidateNames = new Set(
    [normaliseDocumentName(title), normaliseDocumentName(originalFilename)]
      .filter(Boolean)
  );

  if (!candidateNames.size) return null;

  const libraryItems = await prisma.libraryItem.findMany({
    where: { ...scope, status: "ACTIVE" },
    select: {
      id: true,
      title: true,
      versions: {
        where: { role: "ORIGINAL" },
        select: {
          mediaAsset: {
            select: { originalFilename: true },
          },
        },
      },
    },
  });

  for (const item of libraryItems) {
    const existingNames = [
      item.title,
      ...item.versions.map((version) => version.mediaAsset.originalFilename),
    ];

    if (existingNames.some((name) => candidateNames.has(normaliseDocumentName(name)))) {
      return { id: item.id, title: item.title, location: "Project Library" };
    }
  }

  const mediaAssets = await prisma.mediaAsset.findMany({
    where: {
      ...scope,
            ...(excludeMediaAssetId ? { id: { not: excludeMediaAssetId } } : {}),
      status: "AVAILABLE",
      mimeType: { in: [...DOCUMENT_TYPES] },
      libraryVersions: { none: {} },
      documentOutputJobs: { none: {} },
    },
    select: {
      id: true,
      originalFilename: true,
    },
  });

  const duplicateAsset = mediaAssets.find((asset) =>
    candidateNames.has(normaliseDocumentName(asset.originalFilename))
  );

  return duplicateAsset
    ? {
        id: duplicateAsset.id,
        title: getDocumentTitle(duplicateAsset.originalFilename),
        location: "Media Library",
      }
    : null;
}
