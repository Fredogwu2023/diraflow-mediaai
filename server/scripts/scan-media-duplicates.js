
import "dotenv/config";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { prisma } from "../src/lib/prisma.js";
import { downloadStoredObjectToFile } from "../src/services/storage.service.js";

async function sha256(filePath) {
  const hash = createHash("sha256");

  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }

  return hash.digest("hex");
}

async function main() {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is missing. Scan cancelled.");
  }

  const tempDir = await mkdtemp(path.join(os.tmpdir(), "diraflow-media-scan-"));

  try {
    const assets = await prisma.mediaAsset.findMany({
      select: {
        id: true,
        organizationId: true,
        workspaceId: true,
        contentId: true,
        storageKey: true,
        originalFilename: true,
        mimeType: true,
        sizeBytes: true,
        status: true,
        videoRenderJob: { select: { id: true } },
        libraryVersions: { select: { id: true } },
        documentSourceJobs: { select: { id: true } },
        documentOutputJobs: { select: { id: true } },
        actorAssets: { select: { id: true } },
        actorConsents: { select: { id: true } },
      },
      orderBy: { createdAt: "asc" },
    });

    const groups = new Map();
    const failures = [];

    console.log(`Scanning ${assets.length} MediaAsset records...`);

    for (const asset of assets) {
      const filePath = path.join(tempDir, `${asset.id}.bin`);

      try {
        await downloadStoredObjectToFile({
          key: asset.storageKey,
          filePath,
        });

        const hash = await sha256(filePath);
        const groupKey = `${asset.organizationId}:${asset.workspaceId}:${hash}`;

        const references = {
          content: asset.contentId ? 1 : 0,
          videoRenderJob: asset.videoRenderJob ? 1 : 0,
          libraryVersions: asset.libraryVersions.length,
          documentSourceJobs: asset.documentSourceJobs.length,
          documentOutputJobs: asset.documentOutputJobs.length,
          actorAssets: asset.actorAssets.length,
          actorConsents: asset.actorConsents.length,
        };

        const referenceCount = Object.values(references)
          .reduce((total, count) => total + count, 0);

        const record = {
          id: asset.id,
          filename: asset.originalFilename,
          storageKey: asset.storageKey,
          mimeType: asset.mimeType,
          sizeBytes: Number(asset.sizeBytes),
          status: asset.status,
          sha256: hash,
          referenceCount,
          references,
        };

        if (!groups.has(groupKey)) groups.set(groupKey, []);
        groups.get(groupKey).push(record);

        console.log(`Scanned: ${asset.originalFilename}`);
      } catch (error) {
        failures.push({
          id: asset.id,
          filename: asset.originalFilename,
          error: error.message,
        });
        console.error(`FAILED: ${asset.originalFilename}: ${error.message}`);
      } finally {
        await rm(filePath, { force: true }).catch(() => {});
      }
    }

    const duplicates = [...groups.values()]
      .filter((group) => group.length > 1)
      .map((group) => ({
        organisationId: assets.find((a) => a.id === group[0].id)?.organizationId,
        workspaceId: assets.find((a) => a.id === group[0].id)?.workspaceId,
        sha256: group[0].sha256,
        assets: group,
        potentialRecoverableBytes: group
          .slice(1)
          .reduce((total, asset) => total + asset.sizeBytes, 0),
      }));

    const report = {
      generatedAt: new Date().toISOString(),
      mode: "READ_ONLY",
      scannedAssets: assets.length,
      failedDownloads: failures.length,
      duplicateGroups: duplicates.length,
      potentialRecoverableBytes: duplicates.reduce(
        (total, group) => total + group.potentialRecoverableBytes,
        0
      ),
      duplicates,
      failures,
    };

    console.log("\nREAD-ONLY DUPLICATE SCAN REPORT");
    console.log(JSON.stringify(report, null, 2));
    console.log("\nNo database records or stored objects were changed.");
  } finally {
    await rm(tempDir, { recursive: true, force: true });
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error("SCAN FAILED:", error.message);
  process.exitCode = 1;
});
