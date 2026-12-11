export function getProductionJobDetail(record, jobId) {
  if (!record || !jobId || record.jobId !== jobId) {
    return null
  }

  return record.job ?? null
}
