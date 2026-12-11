export function resolveMacusHandoffDurations({
  reused,
  job,
  programmeDurationSeconds,
  commercialDurationSeconds,
  expectedCommercialDurationSeconds,
}) {
  const handoffProgrammeDurationSeconds = reused
    ? Number(job?.programmeDurationSeconds)
    : Number(programmeDurationSeconds);

  const handoffCommercialDurationSeconds = reused
    ? Number(job?.commercialDurationSeconds)
    : Number(commercialDurationSeconds);

  if (
    !Number.isInteger(handoffProgrammeDurationSeconds) ||
    handoffProgrammeDurationSeconds <= 0 ||
    !Number.isFinite(handoffCommercialDurationSeconds) ||
    handoffCommercialDurationSeconds < 0 ||
    handoffCommercialDurationSeconds > 180 ||
    handoffProgrammeDurationSeconds + handoffCommercialDurationSeconds > 1200
  ) {
    throw new Error("Macus returned invalid saved programme or commercial durations.");
  }

  if (
    expectedCommercialDurationSeconds !== undefined &&
    (
      !Number.isFinite(expectedCommercialDurationSeconds) ||
      expectedCommercialDurationSeconds < 0 ||
      expectedCommercialDurationSeconds > 180 ||
      Math.abs(
        handoffCommercialDurationSeconds - expectedCommercialDurationSeconds
      ) > 0.05
    )
  ) {
    throw new Error("Macus commercial duration does not match the verified Live News placement.");
  }

  return {
    programmeDurationSeconds: handoffProgrammeDurationSeconds,
    commercialDurationSeconds: handoffCommercialDurationSeconds,
  };
}
