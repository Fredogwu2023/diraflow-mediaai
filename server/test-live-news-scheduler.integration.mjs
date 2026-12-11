import "dotenv/config";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const originalDatabaseUrl = process.env.DATABASE_URL;
if (!originalDatabaseUrl) throw new Error("DATABASE_URL is missing.");

const testDatabaseUrl = new URL(originalDatabaseUrl);
testDatabaseUrl.pathname = "/diraflow_mediaai_concurrency_test";
process.env.DATABASE_URL = testDatabaseUrl.toString();

const temporaryStorageRoot = await mkdtemp(path.join(os.tmpdir(), "diraflow-live-news-test-"));
process.env.MEDIA_STORAGE_MODE = "local";
process.env.MEDIA_STORAGE_ROOT = temporaryStorageRoot;

const { prisma } = await import("./src/lib/prisma.js");
const {
  ensureNewsEditionSchedule,
  ensureNewsroomAgents,
  lagosDateParts,
  lagosLocalHourToInstant,
  ingestNewsSource,
  renewNewsEditionLease,
  LIVE_NEWS_EDITION_HOURS,
  parseRss,
  normalizedDedupeKey,
  prepareJunadosBulletin,
} = await import("./src/services/live-news.service.js");

const fixtureServer = http.createServer((request, response) => {
  if (request.url !== "/fixture.xml") {
    response.writeHead(404).end("Not found");
    return;
  }
  response.writeHead(200, { "Content-Type": "application/rss+xml" });
  response.end(`<?xml version="1.0"?>
<rss version="2.0">
  <channel>
    <title>Controlled DiraFlow Test Fixture</title>
    <item>
      <title>Controlled fixture: isolated scheduler test headline</title>
      <link>https://example.invalid/test-story/1</link>
      <guid>controlled-fixture-1</guid>
      <pubDate>Thu, 27 Nov 2026 12:00:00 GMT</pubDate>
      <description>Controlled test data for isolated Live News integration verification.</description>
    </item>
  </channel>
</rss>`);
});

await new Promise((resolve) => fixtureServer.listen(0, "127.0.0.1", resolve));
const fixturePort = fixtureServer.address().port;
const fixtureFeedUrl = `http://127.0.0.1:${fixturePort}/fixture.xml`;

let organizationId;
let workspaceId;
let userId;
const sourceIds = [];
const storyIds = [];
const editionIds = [];
const agentIds = [];
const actionIds = [];

async function runOnceWorker() {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.platform === "win32" ? "cmd.exe" : "npm",
      process.platform === "win32"
        ? ["/d", "/s", "/c", "npm run live-news:worker -- --once"]
        : ["run", "live-news:worker", "--", "--once"],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          DATABASE_URL: testDatabaseUrl.toString(),
          MEDIA_STORAGE_MODE: "local",
          MEDIA_STORAGE_ROOT: temporaryStorageRoot,
          LIVE_NEWS_POLL_INTERVAL_MS: "5000",
          LIVE_NEWS_LEASE_SECONDS: "60",
          LIVE_NEWS_WORKSPACE_ID: workspaceId,
          LIVE_NEWS_ORGANIZATION_ID: organizationId,
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error(`Live News worker timed out.\n${stdout}\n${stderr}`));
    }, 30000);
    child.on("exit", (code) => {
      clearTimeout(timeout);
      resolve({ code, stdout, stderr });
    });
  });
}

try {
  const dbRows = await prisma.$queryRaw`
    SELECT current_database() AS name
  `;
  const databaseName = dbRows[0]?.name;
  assert.equal(databaseName, "diraflow_mediaai_concurrency_test");
  console.log(`Verified database: ${databaseName}`);
  console.log(`Verified temporary storage: ${temporaryStorageRoot}`);

  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  const organization = await prisma.organization.create({
    data: { name: `Live News Test ${suffix}`, slug: `live-news-test-${suffix}` },
  });
  organizationId = organization.id;
  const user = await prisma.user.create({
    data: {
      email: `live-news-test-${suffix}@example.invalid`,
      passwordHash: "isolated-test-only",
      firstName: "Live News",
      lastName: "Test",
    },
  });
  userId = user.id;
  const workspace = await prisma.workspace.create({
    data: {
      organizationId,
      name: `Live News Workspace ${suffix}`,
      slug: `live-news-workspace-${suffix}`,
    },
  });
  workspaceId = workspace.id;

  await prisma.organizationMember.create({ data: { organizationId, userId } });
  await prisma.workspaceMember.create({ data: { workspaceId, userId } });

  await ensureNewsEditionSchedule({ organizationId, workspaceId });
  await ensureNewsEditionSchedule({ organizationId, workspaceId });
  await ensureNewsroomAgents({ organizationId, workspaceId });

  const scheduled = await prisma.newsEdition.findMany({
    where: { organizationId, workspaceId },
  });
  assert.equal(new Set(scheduled.map((edition) => edition.scheduledIdentity)).size, scheduled.length);
  assert.deepEqual(LIVE_NEWS_EDITION_HOURS, [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22]);

  const today = lagosDateParts(new Date());
  for (const hour of LIVE_NEWS_EDITION_HOURS) {
    const instant = lagosLocalHourToInstant({
      year: today.year,
      month: today.month,
      day: today.day,
      hour,
    });
    const actualLagosHour = Number(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: "Africa/Lagos",
        hour: "2-digit",
        hourCycle: "h23",
      }).format(instant),
    );
    assert.equal(actualLagosHour, hour);
  }

  const source = await prisma.newsSource.create({
    data: {
      organizationId,
      workspaceId,
      name: "Controlled Local RSS Fixture",
      sourceUrl: "https://example.invalid/controlled-fixture",
      feedUrl: fixtureFeedUrl,
      sourceType: "INTERNATIONAL",
      pollingEnabled: true,
      pollIntervalSeconds: 900,
      nextPollAt: null,
    },
  });
  sourceIds.push(source.id);

  const heldEdition = await prisma.newsEdition.create({
    data: {
      organizationId,
      workspaceId,
      editionNumber: 99,
      scheduledIdentity: `test-held-${suffix}`,
      scheduledAt: new Date(Date.now() - 60000),
      timezone: "Africa/Lagos",
      status: "SCHEDULED",
      maxAttempts: 3,
    },
  });
  editionIds.push(heldEdition.id);

  const interruptedEdition = await prisma.newsEdition.create({
    data: {
      organizationId,
      workspaceId,
      editionNumber: 97,
      scheduledIdentity: `test-interrupted-${suffix}`,
      scheduledAt: new Date(Date.now() - 60000),
      timezone: "Africa/Lagos",
      status: "PROCESSING",
      leaseOwner: "interrupted-test-worker",
      leaseExpiresAt: new Date(Date.now() - 60000),
      heartbeatAt: new Date(Date.now() - 120000),
      attemptCount: 1,
      maxAttempts: 3,
    },
  });
  editionIds.push(interruptedEdition.id);

  const terminalEdition = await prisma.newsEdition.create({
    data: {
      organizationId,
      workspaceId,
      editionNumber: 96,
      scheduledIdentity: `test-terminal-${suffix}`,
      scheduledAt: new Date(Date.now() - 60000),
      timezone: "Africa/Lagos",
      status: "PROCESSING",
      leaseOwner: "terminal-test-worker",
      leaseExpiresAt: new Date(Date.now() - 60000),
      heartbeatAt: new Date(Date.now() - 120000),
      attemptCount: 3,
      maxAttempts: 3,
    },
  });
  editionIds.push(terminalEdition.id);

  const fixtureItems = parseRss(`<?xml version="1.0"?><rss><channel><item><title>Controlled fixture: isolated scheduler test headline</title><link>https://example.invalid/test-story/1</link><pubDate>Thu, 27 Nov 2026 12:00:00 GMT</pubDate></item></channel></rss>`);
  assert.equal(fixtureItems.length, 1);

  const firstIngest = await ingestNewsSource({
    organizationId,
    workspaceId,
    sourceId: source.id,
  });
  assert.ok(firstIngest.ingested >= 1);
  const ingestedStories = await prisma.newsStory.findMany({
    where: { organizationId, workspaceId, sourceId: source.id, title: "Controlled fixture: isolated scheduler test headline" },
  });
  assert.equal(ingestedStories.length, 1);
  storyIds.push(...ingestedStories.map((story) => story.id));

  const secondIngest = await ingestNewsSource({
    organizationId,
    workspaceId,
    sourceId: source.id,
  });
  assert.ok(secondIngest.deduplicated >= 1);
  assert.equal(
    await prisma.newsStory.count({
      where: { organizationId, workspaceId, sourceId: source.id, title: "Controlled fixture: isolated scheduler test headline" },
    }),
    1,
  );

  const workerResult = await runOnceWorker();
  assert.equal(workerResult.code, 0, `${workerResult.stdout}\n${workerResult.stderr}`);
  console.log("Live News worker --once start/stop evidence:");
  console.log(workerResult.stdout.trim());

  const heldAfter = await prisma.newsEdition.findUnique({ where: { id: heldEdition.id } });
  assert.equal(heldAfter.status, "HELD");
  assert.equal(heldAfter.heldReason, "NO VERIFIED NEWS");
  assert.equal(heldAfter.actualCommercialDurationSeconds ?? 0, 0);

  const approvedStory = await prisma.newsStory.create({
    data: {
      organizationId,
      workspaceId,
      sourceId: source.id,
      title: "Isolated test approved story",
      summary: "This test story is manually classified as approved and contains no invented external claim.",
      sourceUrl: "https://example.invalid/approved-test-story",
      status: "APPROVED",
      dedupeKey: normalizedDedupeKey("isolated test approved story"),
      originalPublishedAt: new Date("2026-11-27T12:00:00.000Z"),
      approvedAt: new Date(),
      approvedById: user.id,
      subject: "Test",
      geography: "Isolated",
    },
  });
  storyIds.push(approvedStory.id);
  const approvedEdition = await prisma.newsEdition.create({
    data: {
      organizationId,
      workspaceId,
      editionNumber: 98,
      scheduledIdentity: `test-approved-${suffix}`,
      scheduledAt: new Date(Date.now() - 60000),
      timezone: "Africa/Lagos",
      status: "SCHEDULED",
      maxAttempts: 3,
    },
  });
  editionIds.push(approvedEdition.id);
  const approvedWorkerResult = await runOnceWorker();
  assert.equal(approvedWorkerResult.code, 0, `${approvedWorkerResult.stdout}\n${approvedWorkerResult.stderr}`);
  const approvedAfter = await prisma.newsEdition.findUnique({ where: { id: approvedEdition.id } });
  assert.equal(approvedAfter.status, "QUEUED");
  assert.match(approvedAfter.bulletinScript || "", /manually classified as approved/);

  const recoveredInterruption = await prisma.newsEdition.findUnique({ where: { id: interruptedEdition.id } });
  assert.equal(recoveredInterruption.status, "SCHEDULED");
  assert.equal(recoveredInterruption.leaseOwner, null);
  assert.equal(recoveredInterruption.leaseExpiresAt, null);

  const terminalAfter = await prisma.newsEdition.findUnique({ where: { id: terminalEdition.id } });
  assert.equal(terminalAfter.status, "FAILED");
  assert.equal(terminalAfter.errorCode, "LIVE_NEWS_RETRY_LIMIT");

  const leaseEdition = await prisma.newsEdition.create({
    data: {
      organizationId,
      workspaceId,
      editionNumber: 95,
      scheduledIdentity: `test-heartbeat-${suffix}`,
      scheduledAt: new Date(),
      timezone: "Africa/Lagos",
      status: "PROCESSING",
      leaseOwner: "heartbeat-test-worker",
      leaseExpiresAt: new Date(Date.now() + 30000),
      heartbeatAt: new Date(Date.now() - 10000),
      attemptCount: 1,
      maxAttempts: 3,
    },
  });
  editionIds.push(leaseEdition.id);
  const beforeLeaseExpiry = leaseEdition.leaseExpiresAt;
  const renewed = await renewNewsEditionLease({
    editionId: leaseEdition.id,
    workerId: "heartbeat-test-worker",
    leaseSeconds: 60,
  });
  assert.equal(renewed, true);
  const renewedEdition = await prisma.newsEdition.findUnique({ where: { id: leaseEdition.id } });
  assert.ok(renewedEdition.leaseExpiresAt.valueOf() > beforeLeaseExpiry.valueOf());
  assert.ok(renewedEdition.heartbeatAt instanceof Date);

  const competingEdition = await prisma.newsEdition.create({
    data: {
      organizationId,
      workspaceId,
      editionNumber: 94,
      scheduledIdentity: `test-competing-${suffix}`,
      scheduledAt: new Date(),
      timezone: "Africa/Lagos",
      status: "SCHEDULED",
      maxAttempts: 3,
    },
  });
  editionIds.push(competingEdition.id);
  const now = new Date();
  const claimResults = await Promise.all([
    prisma.newsEdition.updateMany({
      where: { id: competingEdition.id, status: "SCHEDULED" },
      data: { status: "PROCESSING", leaseOwner: "worker-a", leaseExpiresAt: new Date(now.valueOf() + 60000), attemptCount: { increment: 1 } },
    }),
    prisma.newsEdition.updateMany({
      where: { id: competingEdition.id, status: "SCHEDULED" },
      data: { status: "PROCESSING", leaseOwner: "worker-b", leaseExpiresAt: new Date(now.valueOf() + 60000), attemptCount: { increment: 1 } },
    }),
  ]);
  assert.equal(claimResults.reduce((total, result) => total + result.count, 0), 1);
  const competingAfter = await prisma.newsEdition.findUnique({ where: { id: competingEdition.id } });
  assert.equal(competingAfter.status, "PROCESSING");
  assert.equal(competingAfter.attemptCount, 1);

  const prepareResult = await prepareJunadosBulletin({
    organizationId,
    workspaceId,
    editionId: approvedEdition.id,
  });
  assert.equal(prepareResult.held, false);
  assert.match(prepareResult.script, /Source:/);

  console.log(JSON.stringify({
    heldEditionId: heldEdition.id,
    approvedEditionId: approvedEdition.id,
    interruptedEditionId: interruptedEdition.id,
    terminalEditionId: terminalEdition.id,
    heartbeatEditionId: leaseEdition.id,
    competingEditionId: competingEdition.id,
  }));

  console.log("PASS: isolated Live News scheduler integration verification completed.");
} finally {
  fixtureServer.close();
  if (workspaceId) {
    await prisma.newsVerificationAudit.deleteMany({ where: { organizationId, workspaceId } }).catch(() => {});
    await prisma.newsStory.deleteMany({ where: { organizationId, workspaceId } }).catch(() => {});
    await prisma.newsSource.deleteMany({ where: { organizationId, workspaceId } }).catch(() => {});
    await prisma.newsEdition.deleteMany({ where: { organizationId, workspaceId } }).catch(() => {});
    await prisma.newsAgentAction.deleteMany({ where: { organizationId, workspaceId } }).catch(() => {});
    await prisma.newsroomAgent.deleteMany({ where: { organizationId, workspaceId } }).catch(() => {});
  } else {
    await prisma.newsStory.deleteMany({ where: { id: { in: storyIds } } }).catch(() => {});
    await prisma.newsSource.deleteMany({ where: { id: { in: sourceIds } } }).catch(() => {});
  }
  await prisma.workspace.deleteMany({ where: { id: workspaceId } }).catch(() => {});
  await prisma.organization.deleteMany({ where: { id: organizationId } }).catch(() => {});
  await prisma.$disconnect();
  await rm(temporaryStorageRoot, { recursive: true, force: true });
  console.log("Cleanup: isolated test records and temporary storage removed.");
}
