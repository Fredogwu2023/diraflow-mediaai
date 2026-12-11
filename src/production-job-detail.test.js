import assert from 'node:assert/strict'
import test from 'node:test'

import { getProductionJobDetail } from './production-job-detail.js'

test('production job detail is empty when there is no record or job ID', () => {
  assert.equal(getProductionJobDetail(null, undefined), null)
  assert.equal(getProductionJobDetail(undefined, 'job-1'), null)
  assert.equal(getProductionJobDetail(null, 'job-1'), null)
})

test('production job detail is returned only for the matching loaded job', () => {
  const job = { id: 'job-1', status: 'RENDERING' }

  assert.equal(getProductionJobDetail({ jobId: 'job-1', job }, 'job-1'), job)
  assert.equal(getProductionJobDetail({ jobId: 'job-2', job }, 'job-1'), null)
  assert.equal(getProductionJobDetail({ jobId: 'job-1' }, 'job-1'), null)
})
