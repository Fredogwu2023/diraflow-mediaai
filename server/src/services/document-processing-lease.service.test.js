import assert from "node:assert/strict";
import test from "node:test";

import {
  enqueueDocumentProcessingJob,
} from "./document-processing-lease.service.js";

function createSerializedPrismaDouble(initialJobs = []) {
  const jobs = [...initialJobs];
  let nextId = 1;
  let transactionTail = Promise.resolve();
  const tx = {
    async $queryRaw() {
      return [{ id: "source-asset" }];
    },
    documentProcessingJob: {
      async findFirst({ where }) {
        return jobs.find((job) =>
          job.organizationId === where.organizationId &&
          job.workspaceId === where.workspaceId &&
          job.sourceMediaAssetId === where.sourceMediaAssetId &&
          job.operation === where.operation &&
          (
            where.status.in
              ? where.status.in.includes(job.status)
              : job.status === where.status &&
                (!where.outputMediaAssetId || job.outputMediaAssetId !== null)
          )
        ) || null;
      },
      async create({ data }) {
        const job = { id: `job-${nextId++}`, ...data };
        jobs.push(job);
        return job;
      },
    },
  };

  return {
    jobs,
    async $transaction(callback) {
      const operation = transactionTail.then(() => callback(tx));
      transactionTail = operation.catch(() => {});
      return operation;
    },
  };
}

const request = {
  organizationId: "organization-1",
  workspaceId: "workspace-1",
  requestedById: "user-1",
  sourceMediaAssetId: "source-asset",
};

test("concurrent extraction requests reuse one active job", async () => {
  const prismaClient = createSerializedPrismaDouble();

  const [first, second] = await Promise.all([
    enqueueDocumentProcessingJob({ ...request, prismaClient }),
    enqueueDocumentProcessingJob({ ...request, prismaClient }),
  ]);

  assert.equal(prismaClient.jobs.length, 1);
  assert.equal(first.job.id, second.job.id);
  assert.deepEqual(
    [first.reused, second.reused].sort(),
    [false, true]
  );
});

test("a failed extraction can be retried without duplicating an active job", async () => {
  const prismaClient = createSerializedPrismaDouble([
    {
      id: "failed-job",
      ...request,
      operation: "EXTRACT_TEXT",
      status: "FAILED",
    },
  ]);

  const [first, second] = await Promise.all([
    enqueueDocumentProcessingJob({ ...request, prismaClient }),
    enqueueDocumentProcessingJob({ ...request, prismaClient }),
  ]);

  assert.equal(prismaClient.jobs.length, 2);
  assert.equal(first.job.id, second.job.id);
  assert.ok(["QUEUED", "PROCESSING"].includes(first.job.status));
});

test("a completed extraction with output is reused instead of creating duplicate assets", async () => {
  const completedJob = {
    id: "completed-job",
    ...request,
    operation: "EXTRACT_TEXT",
    status: "COMPLETED",
    outputMediaAssetId: "extracted-asset",
  };
  const prismaClient = createSerializedPrismaDouble([completedJob]);

  const result = await enqueueDocumentProcessingJob({ ...request, prismaClient });

  assert.equal(prismaClient.jobs.length, 1);
  assert.equal(result.job.id, completedJob.id);
  assert.equal(result.reused, true);
});

test("enqueue rejects missing source context before opening a transaction", async () => {
  let transactionStarted = false;
  const prismaClient = {
    async $transaction() {
      transactionStarted = true;
    },
  };

  await assert.rejects(
    enqueueDocumentProcessingJob({
      ...request,
      sourceMediaAssetId: "",
      prismaClient,
    }),
    /source asset are required/
  );
  assert.equal(transactionStarted, false);
});
