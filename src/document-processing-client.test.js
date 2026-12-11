import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DocumentJobError,
  pollDocumentJob,
} from './document-processing-client.js'

function statusResponse(job, status = 200) {
  return {
    status,
    ok: status >= 200 && status < 300,
    async json() {
      return status === 404 ? { success: false } : { success: true, job }
    },
  }
}

test('pollDocumentJob resolves only after a completed job has an extracted version', async () => {
  const job = {
    id: 'job-1',
    status: 'COMPLETED',
    extractedVersion: { id: 'version-1' },
  }
  const result = await pollDocumentJob({
    jobId: job.id,
    statusUrl: '/jobs/job-1',
    fetchImpl: async () => statusResponse(job),
  })

  assert.equal(result.extractedVersion.id, 'version-1')
})

test('pollDocumentJob reports terminal failure and preserves the job ID', async () => {
  await assert.rejects(
    pollDocumentJob({
      jobId: 'job-failed',
      statusUrl: '/jobs/job-failed',
      fetchImpl: async () => statusResponse({
        id: 'job-failed',
        status: 'FAILED',
        error: 'Invalid PDF',
      }),
    }),
    (error) => {
      assert.ok(error instanceof DocumentJobError)
      assert.equal(error.kind, 'failed')
      assert.equal(error.jobId, 'job-failed')
      assert.match(error.message, /Invalid PDF/)
      return true
    }
  )
})

test('pollDocumentJob detects an expired worker lease without changing job status', async () => {
  await assert.rejects(
    pollDocumentJob({
      jobId: 'job-stale',
      statusUrl: '/jobs/job-stale',
      now: () => Date.parse('2026-01-01T00:05:00Z'),
      fetchImpl: async () => statusResponse({
        id: 'job-stale',
        status: 'PROCESSING',
        heartbeatAt: '2026-01-01T00:00:00Z',
        leaseExpiresAt: '2026-01-01T00:02:00Z',
      }),
    }),
    (error) => {
      assert.equal(error.kind, 'stalled-job')
      assert.equal(error.status, 'PROCESSING')
      assert.match(error.message, /was not marked failed/)
      return true
    }
  )
})

test('pollDocumentJob reports a long-queued job as stalled using its server timestamps', async () => {
  await assert.rejects(
    pollDocumentJob({
      jobId: 'job-queued',
      statusUrl: '/jobs/job-queued',
      now: () => Date.parse('2026-01-01T00:10:00Z'),
      fetchImpl: async () => statusResponse({
        id: 'job-queued',
        status: 'QUEUED',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      }),
    }),
    (error) => {
      assert.equal(error.kind, 'stalled-job')
      assert.equal(error.status, 'QUEUED')
      return true
    }
  )
})

test('pollDocumentJob handles missing jobs explicitly', async () => {
  await assert.rejects(
    pollDocumentJob({
      jobId: 'job-missing',
      statusUrl: '/jobs/job-missing',
      fetchImpl: async () => statusResponse(null, 404),
    }),
    (error) => error.kind === 'missing-job' && error.jobId === 'job-missing'
  )
})

test('pollDocumentJob has a hard monitoring bound and never overlaps status requests', async () => {
  let clock = 0
  let activeRequests = 0
  let maxActiveRequests = 0

  await assert.rejects(
    pollDocumentJob({
      jobId: 'job-timeout',
      statusUrl: '/jobs/job-timeout',
      now: () => clock,
      maxMonitorMs: 2500,
      queuedStaleMs: 10_000,
      pollIntervalMs: 1000,
      sleepImpl: async (milliseconds) => {
        clock += milliseconds
      },
      fetchImpl: async () => {
        activeRequests += 1
        maxActiveRequests = Math.max(maxActiveRequests, activeRequests)
        await Promise.resolve()
        activeRequests -= 1
        return statusResponse({
          id: 'job-timeout',
          status: 'QUEUED',
          createdAt: new Date(clock).toISOString(),
          updatedAt: new Date(clock).toISOString(),
        })
      },
    }),
    (error) => error.kind === 'monitor-timeout' && error.status === 'QUEUED'
  )

  assert.equal(maxActiveRequests, 1)
})
