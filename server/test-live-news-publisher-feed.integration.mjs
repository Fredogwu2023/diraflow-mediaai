import "dotenv/config";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const originalDatabaseUrl = process.env.DATABASE_URL;
if (!originalDatabaseUrl) throw new Error("DATABASE_URL is required.");
const testDatabaseUrl = new URL(originalDatabaseUrl);
testDatabaseUrl.pathname = "/diraflow_mediaai_concurrency_test";
process.env.DATABASE_URL = testDatabaseUrl.toString();
const temporaryStorageRoot = await mkdtemp(path.join(os.tmpdir(), "diraflow-rss-source-test-"));
process.env.MEDIA_STORAGE_MODE = "local";
process.env.MEDIA_STORAGE_ROOT = temporaryStorageRoot;

const { prisma } = await import("./src/lib/prisma.js");
const { ingestNewsSource, normalizedDedupeKey } = await import("./src/services/live-news.service.js");

const sourceConfig = {
  name: "BBC News Africa (temporary feed verification)",
  sourceUrl: "https://www.bbc.co.uk/news/world/africa",
  feedUrl: "https://feeds.bbci.co.uk/news/world/africa/rss.xml",
};

let organizationId;
let workspaceId;
let userId;
let sourceId;
let testError;

function isCapturedId(value) {
  return typeof value === "string" && value.trim().length > 0;
}

async function deleteCaptured(label, failures, ready, operation) {
  if (!ready) return;
  try {
    await operation();
  } catch (error) {
    failures.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

try {
  const rows = await prisma.$queryRaw`SELECT current_database() AS name`;
  assert.equal(rows[0]?.name, "diraflow_mediaai_concurrency_test");
  console.log(`Database verified: ${rows[0].name}`);
  console.log(`Temporary storage verified: ${temporaryStorageRoot}`);

  const feedResponse = await fetch(sourceConfig.feedUrl, {
    headers: { Accept: "application/rss+xml, application/xml, text/xml" },
  });
  assert.equal(feedResponse.status, 200);
  const feedXml = await feedResponse.text();
  assert.match(feedXml.slice(0, 500), /<rss\b/i);
  console.log(`Publisher response verified: HTTP ${feedResponse.status}; RSS 2.0`);

  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const organization = await prisma.organization.create({
    data: { name: `Temporary RSS Verification ${suffix}`, slug: `temporary-rss-${suffix}` },
  });
  organizationId = organization.id;
  const user = await prisma.user.create({
    data: {
      email: `temporary-rss-${suffix}@example.invalid`,
      passwordHash: "temporary-test-only",
      firstName: "RSS",
      lastName: "Verification",
    },
  });
  userId = user.id;
  const workspace = await prisma.workspace.create({
    data: { organizationId, name: "Temporary RSS Workspace", slug: `rss-test-${suffix}` },
  });
  workspaceId = workspace.id;
  await prisma.organizationMember.create({ data: { organizationId, userId } });
  await prisma.workspaceMember.create({ data: { workspaceId, userId } });

  const source = await prisma.newsSource.create({
    data: {
      organizationId,
      workspaceId,
      name: sourceConfig.name,
      sourceUrl: sourceConfig.sourceUrl,
      feedUrl: sourceConfig.feedUrl,
      sourceType: "AFRICAN",
      isActive: true,
      pollingEnabled: false,
    },
  });
  sourceId = source.id;

  const first = await ingestNewsSource({ organizationId, workspaceId, sourceId });
  assert.ok(first.ingested > 0, "The live RSS source should yield at least one parsed story.");
  const stored = await prisma.newsStory.findMany({
    where: { organizationId, workspaceId, sourceId },
    include: { source: true },
    take: 100,
  });
  assert.ok(stored.length > 0);
  assert.ok(stored.every((story) => story.status === "DISCOVERED"));
  assert.ok(stored.every((story) => story.source.sourceUrl === sourceConfig.sourceUrl));
  assert.ok(stored.every((story) => new URL(story.sourceUrl).hostname === "www.bbc.co.uk"));
  assert.ok(stored.some((story) => story.originalPublishedAt instanceof Date));
  assert.ok(stored.every((story) => story.ingestedAt instanceof Date));

  const second = await ingestNewsSource({ organizationId, workspaceId, sourceId });
  assert.equal(second.ingested, 0);
  assert.equal(second.deduplicated, first.ingested);
  assert.equal(
    await prisma.newsStory.count({ where: { organizationId, workspaceId, sourceId } }),
    stored.length,
  );
  assert.ok(stored.every((story) => story.dedupeKey === normalizedDedupeKey(story.title)));

  console.log(JSON.stringify({
    publisher: "BBC News Africa",
    sourceId,
    firstIngestion: first,
    repeatIngestion: second,
    storedStories: stored.length,
    editorialState: "DISCOVERED (none marked verified)",
    sampleAttribution: stored[0]?.source.name,
    sourceLinkHost: new URL(stored[0].sourceUrl).hostname,
    publishedAtPresent: stored.filter((story) => story.originalPublishedAt).length,
  }, null, 2));
  console.log("PASS: live BBC RSS fetch, parse, attribution, timestamp persistence and deduplication verified.");
} catch (error) {
  testError = error;
} finally {
  const failures = [];
  const newsScopeReady = isCapturedId(organizationId) && isCapturedId(workspaceId) && isCapturedId(sourceId);
  await deleteCaptured("NewsVerificationAudit", failures, newsScopeReady, () => prisma.newsVerificationAudit.deleteMany({
    where: { organizationId, workspaceId, story: { sourceId } },
  }));
  await deleteCaptured("NewsStory", failures, newsScopeReady, () => prisma.newsStory.deleteMany({
    where: { organizationId, workspaceId, sourceId },
  }));
  await deleteCaptured("NewsAgentAction", failures, newsScopeReady, () => prisma.newsAgentAction.deleteMany({
    where: { organizationId, workspaceId, resourceType: "NewsSource", resourceId: sourceId },
  }));
  await deleteCaptured("NewsSource", failures, newsScopeReady, () => prisma.newsSource.deleteMany({
    where: { id: sourceId, organizationId, workspaceId },
  }));
  await deleteCaptured(
    "WorkspaceMember",
    failures,
    isCapturedId(workspaceId) && isCapturedId(userId),
    () => prisma.workspaceMember.deleteMany({ where: { workspaceId, userId } }),
  );
  await deleteCaptured(
    "OrganizationMember",
    failures,
    isCapturedId(organizationId) && isCapturedId(userId),
    () => prisma.organizationMember.deleteMany({ where: { organizationId, userId } }),
  );
  await deleteCaptured(
    "Workspace",
    failures,
    isCapturedId(workspaceId) && isCapturedId(organizationId),
    () => prisma.workspace.deleteMany({ where: { id: workspaceId, organizationId } }),
  );
  await deleteCaptured(
    "Organization",
    failures,
    isCapturedId(organizationId),
    () => prisma.organization.deleteMany({ where: { id: organizationId } }),
  );
  await deleteCaptured(
    "User",
    failures,
    isCapturedId(userId),
    () => prisma.user.deleteMany({ where: { id: userId } }),
  );
  await deleteCaptured("prisma disconnect", failures, true, () => prisma.$disconnect());
  await deleteCaptured("temporary storage", failures, true, () => rm(temporaryStorageRoot, { recursive: true, force: true }));
  if (failures.length > 0) {
    const cleanupError = new Error(`Publisher-feed cleanup failed:\n${failures.join("\n")}`);
    console.error(cleanupError.message);
    throw testError
      ? new Error(`${testError instanceof Error ? testError.message : String(testError)}\n${cleanupError.message}`)
      : cleanupError;
  }
  console.log("Cleanup completed: test database records and temporary storage removed.");
  if (testError) throw testError;
}
