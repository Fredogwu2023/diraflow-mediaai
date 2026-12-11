import assert from "node:assert/strict";
import test from "node:test";

import { resolveMacusHandoffDurations } from "./live-news-handoff.js";

test("new handoff uses the freshly verified durations", () => {
  assert.deepEqual(
    resolveMacusHandoffDurations({
      reused: false,
      job: null,
      programmeDurationSeconds: 1080,
      commercialDurationSeconds: 120,
    }),
    {
      programmeDurationSeconds: 1080,
      commercialDurationSeconds: 120,
    },
  );
});

test("reused handoff preserves the original render job durations", () => {
  assert.deepEqual(
    resolveMacusHandoffDurations({
      reused: true,
      job: {
        programmeDurationSeconds: 1110,
        commercialDurationSeconds: 90,
      },
      programmeDurationSeconds: 1050,
      commercialDurationSeconds: 150,
    }),
    {
      programmeDurationSeconds: 1110,
      commercialDurationSeconds: 90,
    },
  );
});

test("reused handoff rejects invalid saved durations", () => {
  assert.throws(
    () => resolveMacusHandoffDurations({
      reused: true,
      job: {
        programmeDurationSeconds: 1100,
        commercialDurationSeconds: 150,
      },
      programmeDurationSeconds: 1080,
      commercialDurationSeconds: 120,
    }),
    /invalid saved programme or commercial durations/,
  );
});

test("new handoff rejects commercial runtime above 180 seconds", () => {
  assert.throws(
    () => resolveMacusHandoffDurations({
      reused: false,
      programmeDurationSeconds: 1000,
      commercialDurationSeconds: 200,
    }),
    /invalid saved programme or commercial durations/,
  );
});
test("reused handoff rejects a saved commercial duration that differs from the verified placement", () => {
  assert.throws(
    () => resolveMacusHandoffDurations({
      reused: true,
      job: {
        programmeDurationSeconds: 1110,
        commercialDurationSeconds: 90,
      },
      programmeDurationSeconds: 1050,
      commercialDurationSeconds: 150,
      expectedCommercialDurationSeconds: 150,
    }),
    /does not match the verified Live News placement/,
  );
});

test("reused handoff accepts frame-rounded commercial duration within tolerance", () => {
  assert.deepEqual(
    resolveMacusHandoffDurations({
      reused: true,
      job: {
        programmeDurationSeconds: 1050,
        commercialDurationSeconds: 90.0166666667,
      },
      programmeDurationSeconds: 1050,
      commercialDurationSeconds: 90,
      expectedCommercialDurationSeconds: 90,
    }),
    {
      programmeDurationSeconds: 1050,
      commercialDurationSeconds: 90.0166666667,
    },
  );
});
