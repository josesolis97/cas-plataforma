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
  baselinePositionAt: null,
  ...over,
});

const end = (km: number, source: "device" | "gps" = "device") => ({ km, source, positionId: 9, positionAt: "2026-03-11T09:59:00.000Z" });

test("closeSegment computes the segment between the baseline and the new reading", () => {
  assert.deepEqual(closeSegment(meter(), end(130.5), "2026-03-11T10:00:00.000Z"), {
    startedAt: "2026-03-10T10:00:00.000Z",
    endedAt: "2026-03-11T10:00:00.000Z",
    startKm: 100,
    endKm: 130.5,
    km: 30.5,
    source: "device",
    sourceMismatch: false,
    clamped: false,
    endedPositionAt: "2026-03-11T09:59:00.000Z",
  });
});

test("closeSegment rounds the trip km to 3 decimals", () => {
  assert.equal(closeSegment(meter({ baselineKm: 0.1 }), end(0.30000000000000004 + 0.1234), "x").km, 0.323);
});

test("closeSegment stores 0 with the clamped flag when the odometer went backwards", () => {
  const d = closeSegment(meter(), end(90), "x");
  assert.equal(d.km, 0);
  assert.equal(d.clamped, true);
  assert.equal(d.sourceMismatch, false);
});

test("closeSegment stores no km at all when the source changed", () => {
  const d = closeSegment(meter(), end(120, "gps"), "x");
  assert.equal(d.km, null);
  assert.equal(d.sourceMismatch, true);
  assert.equal(d.clamped, false);
});

test("closeSegment refuses a meter without a baseline", () => {
  assert.throws(() => closeSegment(meter({ baselineKm: null, baselineSource: null }), end(1), "x"));
});
