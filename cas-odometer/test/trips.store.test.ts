import { test } from "node:test";
import assert from "node:assert/strict";
import { OdometerStore } from "../src/store";
import type { TripDraft } from "../src/meter";

const T0 = "2026-03-10T10:00:00.000Z";
const T1 = "2026-03-11T10:00:00.000Z";
const draft: TripDraft = { startedAt: T0, endedAt: T1, startKm: 100, endKm: 130, km: 30, source: "device", sourceMismatch: false, clamped: false, endedPositionAt: "2026-03-11T09:59:00.000Z" };
const reset = (s: OdometerStore, expected = T0, over: Partial<TripDraft> = {}) =>
  s.resetMeter({
    deviceId: 1,
    expectedBaselineAt: expected,
    draft: { ...draft, ...over },
    newBaseline: { km: 130, source: "device", positionId: 9, positionAt: "2026-03-11T09:59:00.000Z" },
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
  assert.equal(s.meter(1)!.baselinePositionAt, "2026-03-11T09:59:00.000Z");
  assert.equal(r.trip.endedPositionAt, "2026-03-11T09:59:00.000Z");
  assert.equal(r.trip.clamped, false);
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
  assert.equal(s.fillBaseline(3, { km: 5, source: "gps", positionId: 1, positionAt: T0 }, T1), true);
  assert.equal(s.fillBaseline(3, { km: 9, source: "gps", positionId: 2 }, "2026-03-12T00:00:00.000Z"), false);
  const m = s.meter(3)!;
  assert.equal(m.baselineKm, 5);
  // The segment starts when the baseline is filled, not when the empty meter was seeded.
  assert.equal(m.baselineAt, T1);
  assert.equal(m.baselinePositionAt, T0);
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

test("a trip with no km (source change) and a clamped one round-trip through the store", () => {
  const s = seeded();
  const r = reset(s, T0, { km: null, sourceMismatch: true })!;
  assert.equal(r.trip.km, null);
  assert.equal(r.trip.sourceMismatch, true);
  const c = s.resetMeter({
    deviceId: 1,
    expectedBaselineAt: T1,
    draft: { ...draft, km: 0, clamped: true },
    newBaseline: { km: 1, source: "device", positionId: 1 },
    at: "2026-03-12T10:00:00.000Z",
    user: { id: 7, name: "Ana" },
    note: null,
  })!;
  assert.equal(c.trip.clamped, true);
  assert.equal(c.trip.km, 0);
  assert.equal(c.meter.baselinePositionAt, null);
});

test("the IN lists are capped at 500 devices", () => {
  const s = new OdometerStore(":memory:");
  const ids = Array.from({ length: 501 }, (_, i) => i + 1);
  assert.throws(() => s.dailyRowsFor(ids, "2026-03-01", "2026-03-02"), /500/);
  assert.throws(() => s.trips(ids, T0, T1), /500/);
  assert.deepEqual(s.trips(ids.slice(0, 500), T0, T1), []);
});
