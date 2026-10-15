import { test } from "node:test";
import assert from "node:assert/strict";
import { closeSegment } from "../src/meter";
import type { Meter } from "../src/store";

const meter = (over: Partial<Meter> = {}): Meter => ({
  deviceId: 1,
  baselineKm: 100,
  baselineSource: "device",
  baselineAt: "2026-03-10T10:00:00.000Z",
  baselinePositionId: 5,
  ...over,
});

test("closeSegment computes the segment between the baseline and the new reading", () => {
  const d = closeSegment(meter(), { km: 130.5, source: "device", positionId: 9 }, "2026-03-11T10:00:00.000Z");
  assert.deepEqual(d, {
    startedAt: "2026-03-10T10:00:00.000Z",
    endedAt: "2026-03-11T10:00:00.000Z",
    startKm: 100,
    endKm: 130.5,
    km: 30.5,
    source: "device",
    sourceMismatch: false,
  });
});

test("closeSegment clamps negative deltas to 0", () => {
  assert.equal(closeSegment(meter(), { km: 90, source: "device", positionId: 9 }, "x").km, 0);
});

test("closeSegment flags a source change between baseline and reading", () => {
  const d = closeSegment(meter(), { km: 120, source: "gps", positionId: 9 }, "x");
  assert.equal(d.sourceMismatch, true);
  assert.equal(d.km, 20);
});

test("closeSegment refuses a meter without a baseline", () => {
  assert.throws(() => closeSegment(meter({ baselineKm: null, baselineSource: null }), { km: 1, source: "gps", positionId: 1 }, "x"));
});
