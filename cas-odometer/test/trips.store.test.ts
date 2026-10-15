import { test } from "node:test";
import assert from "node:assert/strict";
import { OdometerStore } from "../src/store";
import type { TripDraft } from "../src/meter";

const T0 = "2026-03-10T10:00:00.000Z";
const T1 = "2026-03-11T10:00:00.000Z";
const draft: TripDraft = { startedAt: T0, endedAt: T1, startKm: 100, endKm: 130, km: 30, source: "device", sourceMismatch: false };
const reset = (s: OdometerStore, expected = T0, over: Partial<TripDraft> = {}) =>
  s.resetMeter({
    deviceId: 1,
    expectedBaselineAt: expected,
    draft: { ...draft, ...over },
    newBaseline: { km: 130, source: "device", positionId: 9 },
    at: T1,
    user: { id: 7, name: "Ana" },
    note: "ida",
  });

function seeded(): OdometerStore {
  const s = new OdometerStore(":memory:");
  s.seedMeter(1, { km: 100, source: "device", positionId: 5 }, T0);
  return s;
}

test("resetMeter stores the trip and moves the baseline atomically", () => {
  const s = seeded();
  const r = reset(s)!;
  assert.equal(r.trip.km, 30);
  assert.equal(r.trip.userName, "Ana");
  assert.equal(r.trip.note, "ida");
  assert.equal(r.meter.baselineKm, 130);
  assert.equal(r.meter.baselineAt, T1);
  assert.equal(s.meter(1)!.baselineAt, T1);
  assert.equal(s.trips([1], T0, "2026-03-12T00:00:00.000Z").length, 1);
});

test("resetMeter is a compare-and-swap: a stale expectedBaselineAt changes nothing", () => {
  const s = seeded();
  assert.ok(reset(s));
  assert.equal(reset(s, T0), null);
  assert.equal(s.trips([1], T0, "2027-01-01T00:00:00.000Z").length, 1);
  assert.equal(s.meter(1)!.baselineKm, 130);
});

test("resetMeter on a device without a meter returns null", () => {
  assert.equal(reset(new OdometerStore(":memory:")), null);
});

test("soft delete hides the trip from lists but keeps the row", () => {
  const s = seeded();
  const id = reset(s)!.trip.id;
  assert.equal(s.softDelete(id, 7, T1), true);
  assert.equal(s.trips([1], T0, "2027-01-01T00:00:00.000Z").length, 0);
  assert.equal(s.trip(id), null);
  assert.equal(s.softDelete(id, 7, T1), false);
});

test("setNote changes only the note", () => {
  const s = seeded();
  const t = reset(s)!.trip;
  const u = s.setNote(t.id, "vuelta", T1)!;
  assert.equal(u.note, "vuelta");
  assert.equal(u.km, 30);
  assert.equal(s.setNote(999, "x", T1), null);
});

test("trips filters by device and ended_at range", () => {
  const s = seeded();
  reset(s);
  assert.equal(s.trips([2], T0, "2027-01-01T00:00:00.000Z").length, 0);
  assert.equal(s.trips([1], T1, "2027-01-01T00:00:00.000Z").length, 1);
  assert.equal(s.trips([1], "2026-03-11T10:00:00.001Z", "2027-01-01T00:00:00.000Z").length, 0);
  assert.deepEqual(s.trips([], T0, T1), []);
});

test("fillBaseline completes a meter seeded before the device had a position, once", () => {
  const s = new OdometerStore(":memory:");
  s.seedMeter(3, null, T0);
  assert.equal(s.fillBaseline(3, { km: 5, source: "gps", positionId: 1 }), true);
  assert.equal(s.fillBaseline(3, { km: 9, source: "gps", positionId: 2 }), false);
  assert.equal(s.meter(3)!.baselineKm, 5);
});

test("dailyRowsFor scopes by device and lastCompletedDate reports the newest run", () => {
  const s = new OdometerStore(":memory:");
  assert.equal(s.lastCompletedDate(), null);
  s.recordDay("2026-03-09", [{ deviceId: 1, km: 3, source: "summary" }, { deviceId: 2, km: 4, source: "summary" }], T0);
  s.recordDay("2026-03-10", [{ deviceId: 1, km: 5, source: "summary" }], T0);
  assert.equal(s.lastCompletedDate(), "2026-03-10");
  assert.deepEqual(s.dailyRowsFor([2], "2026-03-01", "2026-03-31").map((r) => r.km), [4]);
  assert.equal(s.dailyRowsFor([1, 2], "2026-03-10", "2026-03-10").length, 1);
  assert.deepEqual(s.dailyRowsFor([], "2026-03-01", "2026-03-31"), []);
});
