import { config } from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

const serverRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
config({ path: path.join(serverRoot, ".env") });

const candidateIds = process.argv.slice(2);

if (candidateIds.length !== 4 || new Set(candidateIds).size !== 4) {
  throw new Error(
    "Pass exactly four distinct MediaAsset IDs as command-line arguments."
  );
}

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is missing. Verification cancelled.");
}

const { prisma } = await import("../src/lib/prisma.js");

try {
  const assets = await prisma.mediaAsset.findMany({
    where: { id: { in: candidateIds } },
    select: {
      id: true,
      originalFilename: true,
      storageKey: true,
      sizeBytes: true,
      contentId: true,
      content: { select: { id: true } },
      videoRenderJob: { select: { id: true } },
      libraryVersions: { select: { id: true } },
      documentSourceJobs: { select: { id: true } },
      documentOutputJobs: { select: { id: true } },
      actorAssets: { select: { id: true } },
      actorConsents: { select: { id: true } },
    },
  });

  const report = assets.map((asset) => {
    const relationships = {
      content: asset.content ? [asset.content.id] : [],
      videoRenderJob: asset.videoRenderJob
        ? [asset.videoRenderJob.id]
        : [],
      libraryVersions: asset.libraryVersions.map(({ id }) => id),
      documentSourceJobs: asset.documentSourceJobs.map(({ id }) => id),
      documentOutputJobs: asset.documentOutputJobs.map(({ id }) => id),
      actorAssets: asset.actorAssets.map(({ id }) => id),
      actorConsents: asset.actorConsents.map(({ id }) => id),
    };
    const relationshipCounts = Object.fromEntries(
      Object.entries(relationships).map(([name, ids]) => [name, ids.length])
    );

    return {
      id: asset.id,
      filename: asset.originalFilename,
      storageKey: asset.storageKey,
      sizeBytes: asset.sizeBytes.toString(),
      contentId: asset.contentId,
      relationshipCounts,
      totalRelationshipCount: Object.values(relationshipCounts)
        .reduce((total, count) => total + count, 0),
      relationships,
    };
  });
  const foundIds = new Set(assets.map(({ id }) => id));

  console.log(JSON.stringify({
    mode: "READ_ONLY",
    requestedIds: candidateIds,
    missingIds: candidateIds.filter((id) => !foundIds.has(id)),
    assets: report,
  }, null, 2));
} finally {
  await prisma.$disconnect();
}
