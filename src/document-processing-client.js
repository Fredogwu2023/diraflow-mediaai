export const DOCUMENT_JOB_POLL_INTERVAL_MS = 2000
export const DOCUMENT_JOB_MAX_MONITOR_MS = 30 * 60 * 1000
export const DOCUMENT_JOB_QUEUED_STALE_MS = 5 * 60 * 1000
export const DOCUMENT_JOB_HEARTBEAT_STALE_MS = 2 * 60 * 1000

export class DocumentJobError extends Error {
  constructor(message, { kind, jobId, status } = {}) {
    super(message)
    this.name = 'DocumentJobError'
    this.kind = kind
    this.jobId = jobId
    this.status = status
  }
}

export async function fetchJsonWithTimeout(
  url,
  options = {},
  {
    fetchImpl = fetch,
    timeoutMs = 30_000,
  } = {}
) {
  const controller = new AbortController()
  const callerSignal = options.signal
  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  const abortFromCaller = () => controller.abort(callerSignal.reason)

  if (callerSignal?.aborted) {
    controller.abort(callerSignal.reason)
  } else {
    callerSignal?.addEventListener('abort', abortFromCaller, { once: true })
  }

  try {
    const response = await fetchImpl(url, {
      ...options,
      signal: controller.signal,
    })
    let payload = null

    try {
      payload = await response.json()
    } catch {
      payload = null
    }

    return { response, payload }
  } catch (error) {
    if (callerSignal?.aborted) throw error
    if (timedOut) {
      throw new DocumentJobError(
        'The server request timed out before returning a response.',
        { kind: 'request-timeout' }
      )
    }
    throw error
  } finally {
    clearTimeout(timeout)
    callerSignal?.removeEventListener('abort', abortFromCaller)
  }
}

function parseTime(value) {
  if (typeof value !== 'string') return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

function describeStaleJob(job, nowMs, queuedStaleMs, heartbeatStaleMs) {
  if (job.status === 'QUEUED') {
    const queuedAt = parseTime(job.updatedAt) ?? parseTime(job.createdAt)
    if (queuedAt !== null && nowMs - queuedAt >= queuedStaleMs) {
      return 'The job has remained queued without a worker heartbeat.'
    }
    return null
  }

  if (job.status !== 'PROCESSING') return null

  const leaseExpiresAt = parseTime(job.leaseExpiresAt)
  const heartbeatAt = parseTime(job.heartbeatAt)

  if (leaseExpiresAt !== null && leaseExpiresAt <= nowMs) {
    return 'The worker lease has expired.'
  }
  if (heartbeatAt !== null && nowMs - heartbeatAt >= heartbeatStaleMs) {
    return 'The worker heartbeat is stale.'
  }
  if (
    heartbeatAt === null &&
    nowMs - (parseTime(job.updatedAt) ?? parseTime(job.createdAt) ?? nowMs) >= heartbeatStaleMs
  ) {
    return 'The processing job has no recent worker heartbeat.'
  }
  return null
}

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || new DOMException('Aborted', 'AbortError'))
      return
    }

    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort)
      resolve()
    }, ms)
    const abort = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      reject(signal.reason || new DOMException('Aborted', 'AbortError'))
    }

    signal?.addEventListener('abort', abort, { once: true })
  })
}

export async function pollDocumentJob({
  jobId,
  statusUrl,
  headers = {},
  signal,
  fetchImpl = fetch,
  sleepImpl = wait,
  now = Date.now,
  onJob,
  pollIntervalMs = DOCUMENT_JOB_POLL_INTERVAL_MS,
  maxMonitorMs = DOCUMENT_JOB_MAX_MONITOR_MS,
  queuedStaleMs = DOCUMENT_JOB_QUEUED_STALE_MS,
  heartbeatStaleMs = DOCUMENT_JOB_HEARTBEAT_STALE_MS,
  requestTimeoutMs = 15_000,
}) {
  if (!jobId || !statusUrl) {
    throw new DocumentJobError(
      'A document processing job ID and status URL are required.',
      { kind: 'invalid-request', jobId }
    )
  }

  const startedAt = now()
  let lastJob = null

  while (true) {
    if (signal?.aborted) {
      throw signal.reason || new DOMException('Aborted', 'AbortError')
    }

    const elapsed = now() - startedAt
    if (elapsed >= maxMonitorMs) {
      throw new DocumentJobError(
        `Stopped monitoring document job ${jobId} after ${Math.round(maxMonitorMs / 60_000)} minutes. Its last server status is ${lastJob?.status || 'unknown'}; monitoring did not cancel or fail the job. The original remains in the Media Library.`,
        { kind: 'monitor-timeout', jobId, status: lastJob?.status }
      )
    }

    let result
    try {
      result = await fetchJsonWithTimeout(
        statusUrl,
        { headers, signal },
        { fetchImpl, timeoutMs: requestTimeoutMs }
      )
    } catch (error) {
      if (signal?.aborted) throw error
      throw new DocumentJobError(
        `Could not check document job ${jobId}: ${error.message} The job may continue on the server; the original remains in the Media Library.`,
        { kind: 'status-request-failed', jobId, status: lastJob?.status }
      )
    }

    if (result.response.status === 404) {
      throw new DocumentJobError(
        `Document job ${jobId} was not found or is no longer available in this workspace. The saved original remains in the Media Library.`,
        { kind: 'missing-job', jobId }
      )
    }
    if (!result.response.ok || !result.payload?.success) {
      throw new DocumentJobError(
        result.payload?.message || `Could not check document job ${jobId}.`,
        { kind: 'status-request-failed', jobId, status: lastJob?.status }
      )
    }

    const job = result.payload.job
    if (!job || job.id !== jobId) {
      throw new DocumentJobError(
        `The server returned an invalid status for document job ${jobId}.`,
        { kind: 'invalid-status', jobId }
      )
    }
    lastJob = job
    onJob?.(job)

    if (job.status === 'COMPLETED') {
      if (!job.extractedVersion?.id) {
        throw new DocumentJobError(
          `Document job ${jobId} completed without an available extracted Library version. The original remains in the Media Library.`,
          { kind: 'completed-without-output', jobId, status: job.status }
        )
      }
      return job
    }
    if (job.status === 'FAILED' || job.status === 'CANCELLED') {
      throw new DocumentJobError(
        job.error || job.errorMessage ||
          `Document job ${jobId} ${job.status.toLowerCase()}.`,
        { kind: job.status.toLowerCase(), jobId, status: job.status }
      )
    }
    if (job.status !== 'QUEUED' && job.status !== 'PROCESSING') {
      throw new DocumentJobError(
        `Document job ${jobId} returned unsupported status "${job.status}".`,
        { kind: 'invalid-status', jobId, status: job.status }
      )
    }

    const staleReason = describeStaleJob(
      job,
      now(),
      queuedStaleMs,
      heartbeatStaleMs
    )
    if (staleReason) {
      throw new DocumentJobError(
        `${staleReason} Monitoring stopped for job ${jobId}; the server job was not marked failed. The original remains in the Media Library. Check its status before retrying.`,
        { kind: 'stalled-job', jobId, status: job.status }
      )
    }

    const remaining = maxMonitorMs - (now() - startedAt)
    await sleepImpl(Math.min(pollIntervalMs, remaining), signal)
  }
}
