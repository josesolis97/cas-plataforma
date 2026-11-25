import { test } from "node:test";
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { DocsStore } from "../src/store";
import {
  InvalidOrderError,
  InvalidStopError,
  MAX_STOPS,
  StopDuplicateError,
  StopHasRemitosError,
  StopsChangedError,
  TooManyStopsError,
  TripClosedError,
  type StopInput,
} from "../src/trips-store";

const NOW = new Date("2026-10-28T15:00:00Z");
const START = "2026-10-28T10:00:00.000Z";

function mk() {
  const s = new DocsStore(":memory:");
  return { t: s.trips, db: (s as unknown as { db: DatabaseSync }).db };
}
type T = ReturnType<typeof mk>["t"];
const open = (t: T, deviceId = 1) => t.open({ deviceId, startedAt: START, userId: 9 }, NOW);
const close = (db: DatabaseSync, id: number) => db.prepare("UPDATE trips SET closed_at = ? WHERE id = ?").run("2026-10-28T18:00:00.000Z", id);
const stop = (geofenceId: number, over: Partial<StopInput> = {}): StopInput => ({
  geofenceId,
  name: `Stop ${geofenceId}`,
  area: `CIRCLE (-34.6 -58.4, ${geofenceId})`,
  shape: "circle",
  ...over,
});
const remito = (t: T, tripId: number) => t.addRemito(tripId, { number: "R", customer: "C" }, 9, NOW)!;
const ids = (t: T, tripId: number) => t.listStops(tripId).map((s) => s.geofenceId);
const count = (db: DatabaseSync, table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

test("addStop appends at the next position and freezes name, area, shape and who/when", () => {
  const { t } = mk();
  const trip = open(t);
  const a = t.addStop(trip.id, stop(5, { name: "Depot", area: "POLYGON ((0 0, 0 1, 1 1, 0 0))", shape: "polygon" }), 9, NOW)!;
  const b = t.addStop(trip.id, stop(6), 9, NOW)!;
  assert.deepEqual([a.position, b.position], [0, 1]);
  assert.deepEqual(
    { name: a.name, area: a.area, shape: a.shape, tripId: a.tripId, geofenceId: a.geofenceId, addedBy: a.addedBy, addedAt: a.addedAt },
    { name: "Depot", area: "POLYGON ((0 0, 0 1, 1 1, 0 0))", shape: "polygon", tripId: trip.id, geofenceId: 5, addedBy: 9, addedAt: NOW.toISOString() },
  );
  assert.deepEqual(t.listStops(trip.id).map((s) => s.id), [a.id, b.id]);
  assert.equal(t.addStop(999, stop(1), 9, NOW), null);
});

test("an unsupported area is stored as given with a NULL shape", () => {
  const { t } = mk();
  const trip = open(t);
  const s = t.addStop(trip.id, stop(5, { area: "LINESTRING (0 0, 1 1)", shape: null }), 9, NOW)!;
  assert.equal(s.shape, null);
  assert.equal(s.area, "LINESTRING (0 0, 1 1)");
});

test("addStops adds a batch atomically in order; a duplicate or the limit rolls it all back", () => {
  const { t } = mk();
  const trip = open(t);
  t.addStops(trip.id, [stop(1), stop(2), stop(3)], 9, NOW);
  assert.deepEqual(ids(t, trip.id), [1, 2, 3]);

  assert.throws(() => t.addStops(trip.id, [stop(4), stop(2)], 9, NOW), StopDuplicateError);
  assert.deepEqual(ids(t, trip.id), [1, 2, 3]);
  assert.throws(() => t.addStops(trip.id, [stop(7), stop(7)], 9, NOW), StopDuplicateError);
  assert.deepEqual(ids(t, trip.id), [1, 2, 3]);
});

test("the same geofence twice on one trip is stop_duplicate; on another trip it is fine", () => {
  const { t } = mk();
  const a = open(t);
  const b = open(t, 2);
  t.addStop(a.id, stop(5), 9, NOW);
  assert.throws(() => t.addStop(a.id, stop(5), 9, NOW), StopDuplicateError);
  assert.equal(t.addStop(b.id, stop(5), 9, NOW)!.geofenceId, 5);
});

test("MAX_STOPS is 25: the 26th stop is too_many_stops, also inside a batch", () => {
  const { t } = mk();
  const trip = open(t);
  assert.equal(MAX_STOPS, 25);
  t.addStops(trip.id, Array.from({ length: 25 }, (_, i) => stop(i + 1)), 9, NOW);
  assert.throws(() => t.addStop(trip.id, stop(100), 9, NOW), TooManyStopsError);
  const other = open(t, 2);
  assert.throws(() => t.addStops(other.id, Array.from({ length: 26 }, (_, i) => stop(i + 1)), 9, NOW), TooManyStopsError);
  assert.deepEqual(t.listStops(other.id), []);
});

test("removeStop renumbers positions densely and reports a missing stop", () => {
  const { t } = mk();
  const trip = open(t);
  const [a, b, c] = t.addStops(trip.id, [stop(1), stop(2), stop(3)], 9, NOW)!;
  assert.equal(t.removeStop(trip.id, b!.id), true);
  assert.deepEqual(t.listStops(trip.id).map((s) => [s.id, s.position]), [[a!.id, 0], [c!.id, 1]]);
  assert.equal(t.removeStop(trip.id, b!.id), false);
  assert.equal(t.removeStop(999, a!.id), false);
});

test("removeStop with a linked remito is stop_has_remitos and nothing is unlinked", () => {
  const { t } = mk();
  const trip = open(t);
  const s = t.addStop(trip.id, stop(1), 9, NOW)!;
  const r = remito(t, trip.id);
  t.setRemitoStop(r.id, s.id);
  assert.throws(() => t.removeStop(trip.id, s.id), StopHasRemitosError);
  assert.equal(t.stopIdOfRemito(r.id), s.id);
  assert.equal(t.listStops(trip.id).length, 1);
  t.setRemitoStop(r.id, null);
  assert.equal(t.removeStop(trip.id, s.id), true);
});

test("reorderStops applies a full permutation and renumbers; anything else is invalid_order", () => {
  const { t } = mk();
  const trip = open(t);
  const [a, b, c] = t.addStops(trip.id, [stop(1), stop(2), stop(3)], 9, NOW)!;
  const out = t.reorderStops(trip.id, [c!.id, a!.id, b!.id])!;
  assert.deepEqual(out.map((s) => [s.geofenceId, s.position]), [[3, 0], [1, 1], [2, 2]]);
  assert.deepEqual(ids(t, trip.id), [3, 1, 2]);
  for (const bad of [[a!.id, b!.id], [a!.id, a!.id, b!.id], [a!.id, b!.id, c!.id, 999], [a!.id, b!.id, 999]]) {
    assert.throws(() => t.reorderStops(trip.id, bad), InvalidOrderError);
  }
  assert.deepEqual(ids(t, trip.id), [3, 1, 2]);
  assert.equal(t.reorderStops(999, []), null);
});

test("stop writes on a closed trip are trip_closed", () => {
  const { t, db } = mk();
  const trip = open(t);
  const s = t.addStop(trip.id, stop(1), 9, NOW)!;
  const r = remito(t, trip.id);
  close(db, trip.id);
  assert.throws(() => t.addStop(trip.id, stop(2), 9, NOW), TripClosedError);
  assert.throws(() => t.addStops(trip.id, [stop(2)], 9, NOW), TripClosedError);
  assert.throws(() => t.removeStop(trip.id, s.id), TripClosedError);
  assert.throws(() => t.reorderStops(trip.id, [s.id]), TripClosedError);
  assert.throws(() => t.setRemitoStop(r.id, s.id), TripClosedError);
  assert.deepEqual(ids(t, trip.id), [1]);
});

test("setRemitoStop links, replaces and clears; a stop of another trip is invalid_stop; unknown remito is null", () => {
  const { t } = mk();
  const a = open(t);
  const b = open(t, 2);
  const [s1, s2] = t.addStops(a.id, [stop(1), stop(2)], 9, NOW)!;
  const foreign = t.addStop(b.id, stop(1), 9, NOW)!;
  const r = remito(t, a.id);
  assert.equal(t.stopIdOfRemito(r.id), null);
  t.setRemitoStop(r.id, s1!.id);
  assert.equal(t.stopIdOfRemito(r.id), s1!.id);
  t.setRemitoStop(r.id, s2!.id);
  assert.equal(t.stopIdOfRemito(r.id), s2!.id);
  assert.throws(() => t.setRemitoStop(r.id, foreign.id), InvalidStopError);
  assert.throws(() => t.setRemitoStop(r.id, 999), InvalidStopError);
  assert.equal(t.stopIdOfRemito(r.id), s2!.id);
  t.setRemitoStop(r.id, null);
  assert.equal(t.stopIdOfRemito(r.id), null);
  assert.equal(t.setRemitoStop(999, s1!.id), false);
});

test("remitoLinks lists the remito to stop links of a trip", () => {
  const { t } = mk();
  const trip = open(t);
  const s = t.addStop(trip.id, stop(1), 9, NOW)!;
  const r1 = remito(t, trip.id);
  remito(t, trip.id);
  t.setRemitoStop(r1.id, s.id);
  assert.deepEqual(t.remitoLinks(trip.id), [{ remitoId: r1.id, stopId: s.id }]);
});

test("the trigger backstops a raw write that bypasses the store check", () => {
  const { t, db } = mk();
  const a = open(t);
  const b = open(t, 2);
  const foreign = t.addStop(b.id, stop(1), 9, NOW)!;
  const r = remito(t, a.id);
  assert.throws(() => db.prepare("INSERT INTO remito_stops(remito_id, stop_id) VALUES (?, ?)").run(r.id, foreign.id), /remito_stop_trip_mismatch/);
});

test("removing a remito or a whole trip deletes its stop links and stops", () => {
  const { t, db } = mk();
  const trip = open(t);
  const s = t.addStop(trip.id, stop(1), 9, NOW)!;
  const r1 = remito(t, trip.id);
  const r2 = remito(t, trip.id);
  t.setRemitoStop(r1.id, s.id);
  t.setRemitoStop(r2.id, s.id);
  t.removeRemito(r1.id);
  assert.equal(count(db, "remito_stops"), 1);
  t.remove(trip.id);
  assert.equal(count(db, "remito_stops"), 0);
  assert.equal(count(db, "trip_stops"), 0);
  assert.equal(count(db, "remitos"), 0);
});

test("listTrips filters by status, devices and started_at range, newest first, with counts", () => {
  const { t, db } = mk();
  const mkTrip = (deviceId: number, startedAt: string) => t.open({ deviceId, startedAt, userId: 9 }, NOW);
  const a = mkTrip(1, "2026-10-01T08:00:00.000Z");
  close(db, a.id);
  const b = mkTrip(1, "2026-10-10T08:00:00.000Z");
  const c = mkTrip(2, "2026-10-05T08:00:00.000Z");
  mkTrip(3, "2026-10-06T08:00:00.000Z");
  t.addStop(b.id, stop(1), 9, NOW);
  t.addStop(b.id, stop(2), 9, NOW);
  remito(t, b.id);

  const all = t.listTrips({ deviceIds: [1, 2] });
  assert.deepEqual(all.trips.map((x) => x.id), [b.id, c.id, a.id]);
  assert.equal(all.truncated, false);
  assert.equal(all.trips[0]!.stopCount, 2);
  assert.equal(all.trips[0]!.remitoCount, 1);
  assert.equal(all.trips[1]!.stopCount, 0);

  assert.deepEqual(t.listTrips({ deviceIds: [1, 2], status: "closed" }).trips.map((x) => x.id), [a.id]);
  assert.deepEqual(t.listTrips({ deviceIds: [1, 2], status: "open" }).trips.map((x) => x.id), [b.id, c.id]);
  assert.deepEqual(t.listTrips({ deviceIds: [1, 2], from: "2026-10-05T00:00:00.000Z", to: "2026-10-10T00:00:00.000Z" }).trips.map((x) => x.id), [c.id]);
  assert.deepEqual(t.listTrips({ deviceIds: [2] }).trips.map((x) => x.id), [c.id]);
  assert.deepEqual(t.listTrips({ deviceIds: [] }), { trips: [], truncated: false });
  assert.equal(t.listTrips({}).trips.length, 4);
});

test("listTrips caps at 500 rows and flags truncation", () => {
  const { t, db } = mk();
  const ins = db.prepare("INSERT INTO trips(device_id, started_at, closed_at, created_at) VALUES (?, ?, ?, ?)");
  db.exec("BEGIN");
  for (let i = 0; i < 501; i++) ins.run(1, new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), "2026-02-01T00:00:00.000Z", NOW.toISOString());
  db.exec("COMMIT");
  const r = t.listTrips({ deviceIds: [1] });
  assert.equal(r.trips.length, 500);
  assert.equal(r.truncated, true);
  assert.equal(t.listTrips({ deviceIds: [1], limit: 10 }).trips.length, 10);
});

test("listTrips: exactly the cap, or exactly the limit, is not truncated", () => {
  const { t, db } = mk();
  const ins = db.prepare("INSERT INTO trips(device_id, started_at, closed_at, created_at) VALUES (?, ?, ?, ?)");
  db.exec("BEGIN");
  for (let i = 0; i < 500; i++) ins.run(1, new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), "2026-02-01T00:00:00.000Z", NOW.toISOString());
  db.exec("COMMIT");
  const all = t.listTrips({ deviceIds: [1] });
  assert.equal(all.trips.length, 500);
  assert.equal(all.truncated, false);
  db.prepare("DELETE FROM trips WHERE id > 10").run();
  const ten = t.listTrips({ deviceIds: [1], limit: 10 });
  assert.equal(ten.trips.length, 10);
  assert.equal(ten.truncated, false);
  assert.equal(t.listTrips({ deviceIds: [1], limit: 9 }).truncated, true);
});

test("listTrips range: started_at == from is included, started_at == to is excluded", () => {
  const { t } = mk();
  let dev = 0;
  const at = (iso: string) => t.open({ deviceId: ++dev, startedAt: iso, userId: 9 }, NOW);
  const atFrom = at("2026-10-05T00:00:00.000Z");
  const inside = at("2026-10-07T00:00:00.000Z");
  at("2026-10-10T00:00:00.000Z");
  at("2026-10-04T23:59:59.999Z");
  const r = t.listTrips({ from: "2026-10-05T00:00:00.000Z", to: "2026-10-10T00:00:00.000Z" });
  assert.deepEqual(r.trips.map((x) => x.id), [inside.id, atFrom.id]);
});

test("the trigger keeps a linked stop on its trip: moving it is refused, an unlinked stop can move", () => {
  const { t, db } = mk();
  const a = open(t);
  const b = open(t, 2);
  const linked = t.addStop(a.id, stop(1), 9, NOW)!;
  const free = t.addStop(a.id, stop(2), 9, NOW)!;
  t.setRemitoStop(remito(t, a.id).id, linked.id);
  const move = (id: number) => db.prepare("UPDATE trip_stops SET trip_id = ? WHERE id = ?").run(b.id, id);
  assert.throws(() => move(linked.id), /remito_stop_trip_mismatch/);
  assert.equal(t.listStops(a.id).length, 2);
  move(free.id);
  assert.deepEqual(t.listStops(a.id).map((s) => s.id), [linked.id]);
  assert.deepEqual(t.listStops(b.id).map((s) => s.id), [free.id]);
});

const data = (over: Partial<import("../src/trips-store").CloseData> = {}): import("../src/trips-store").CloseData => ({
  closedAt: "2026-10-28T18:00:00.000Z",
  verdict: "not_applicable",
  distanceM: null,
  coverage: null,
  snapshot: { summaryJson: "{}", lines: [], stops: { minDwellMinutes: 2, mergeGapMinutes: 10, outOfSequence: [], items: [] } },
  snapshotVersion: 2,
  ...over,
});

test("close persists the stops section inside the snapshot", () => {
  const { t } = mk();
  const trip = open(t);
  const done = t.close(trip.id, 9, () => data())!;
  assert.deepEqual(done.snapshot, { summary: {}, lines: [], stops: { minDwellMinutes: 2, mergeGapMinutes: 10, outOfSequence: [], items: [] } });
  assert.equal(done.snapshotVersion, 2);
});

test("close with an expected plan: same plan commits, any difference is stops_changed and writes nothing", () => {
  const { t } = mk();
  const trip = open(t);
  const a = t.addStop(trip.id, stop(1), 9, NOW)!;
  const b = t.addStop(trip.id, stop(2), 9, NOW)!;
  const r = remito(t, trip.id);
  t.setRemitoStop(r.id, a.id);
  const plan = () => ({ stops: t.listStops(trip.id), links: t.remitoLinks(trip.id) });
  const before = plan();

  t.addStop(trip.id, stop(3), 9, NOW);
  assert.throws(() => t.close(trip.id, 9, () => data(), before), StopsChangedError);
  t.removeStop(trip.id, t.listStops(trip.id)[2]!.id);
  t.reorderStops(trip.id, [b.id, a.id]);
  assert.throws(() => t.close(trip.id, 9, () => data(), before), StopsChangedError);
  t.reorderStops(trip.id, [a.id, b.id]);
  t.setRemitoStop(r.id, b.id);
  assert.throws(() => t.close(trip.id, 9, () => data(), before), StopsChangedError);
  t.setRemitoStop(r.id, a.id);
  assert.equal(t.get(trip.id)!.closedAt, null, "nothing written by the refused closes");

  assert.ok(t.close(trip.id, 9, () => data(), plan()));
  assert.notEqual(t.get(trip.id)!.closedAt, null);
});

test("close builds inside the transaction: a build that throws leaves the trip open, and the plan check runs before build", () => {
  const { t } = mk();
  const trip = open(t);
  const before = { stops: t.listStops(trip.id), links: t.remitoLinks(trip.id) };
  t.addStop(trip.id, stop(1), 9, NOW);
  let built = false;
  assert.throws(() => t.close(trip.id, 9, () => ((built = true), data()), before), StopsChangedError);
  assert.equal(built, false);
});

// --- routes support: planned stops at open, stopId on remitos, stops in the trip view ---

test("open with stops creates the trip and every stop in one transaction; a bad list creates nothing", () => {
  const { t, db } = mk();
  const trip = t.open({ deviceId: 1, startedAt: START, userId: 9, stops: [stop(1), stop(2)] }, NOW);
  assert.deepEqual(trip.stops.map((s) => [s.geofenceId, s.position]), [[1, 0], [2, 1]]);
  assert.throws(() => t.open({ deviceId: 2, startedAt: START, userId: 9, stops: [stop(5), stop(5)] }, NOW), StopDuplicateError);
  assert.throws(() => t.open({ deviceId: 2, startedAt: START, userId: 9, stops: Array.from({ length: MAX_STOPS + 1 }, (_, i) => stop(i + 1)) }, NOW), TooManyStopsError);
  assert.equal(count(db, "trips"), 1);
  assert.equal(count(db, "trip_stops"), 2);
  assert.equal(open(t, 2).stops.length, 0, "the failed attempts left no open trip behind");
});

test("trip.get lists the stops and each remito carries its stopId (null when trip-level)", () => {
  const { t } = mk();
  const trip = open(t);
  const s = t.addStop(trip.id, stop(1), 9, NOW)!;
  const linked = t.addRemito(trip.id, { number: "A", customer: "C", stopId: s.id }, 9, NOW)!;
  const loose = remito(t, trip.id);
  assert.equal(linked.stopId, s.id);
  assert.equal(loose.stopId, null);
  const view = t.get(trip.id)!;
  assert.deepEqual(view.stops.map((x) => x.id), [s.id]);
  assert.deepEqual(view.remitos.map((r) => r.stopId), [s.id, null]);
});

test("addRemito with a stop of another trip fails with invalid_stop and persists no remito", () => {
  const { t, db } = mk();
  const a = open(t, 1);
  const b = open(t, 2);
  const foreign = t.addStop(b.id, stop(1), 9, NOW)!;
  assert.throws(() => t.addRemito(a.id, { number: "A", customer: "C", stopId: foreign.id }, 9, NOW), InvalidStopError);
  assert.throws(() => t.addRemito(a.id, { number: "A", customer: "C", stopId: 9999 }, 9, NOW), InvalidStopError);
  assert.equal(count(db, "remitos"), 0);
  assert.equal(count(db, "remito_stops"), 0);
});

test("updateRemito sets, moves and clears the stop link atomically with the other fields", () => {
  const { t, db } = mk();
  const trip = open(t);
  const s1 = t.addStop(trip.id, stop(1), 9, NOW)!;
  const s2 = t.addStop(trip.id, stop(2), 9, NOW)!;
  const r = remito(t, trip.id);
  assert.equal(t.updateRemito(r.id, { stopId: s1.id }, 9, NOW)!.stopId, s1.id);
  assert.equal(t.updateRemito(r.id, { stopId: s2.id }, 9, NOW)!.stopId, s2.id);
  assert.equal(t.updateRemito(r.id, { customer: "Other" }, 9, NOW)!.stopId, s2.id, "an absent stopId keeps the link");
  assert.equal(t.updateRemito(r.id, { stopId: null }, 9, NOW)!.stopId, null);
  const other = open(t, 2);
  const foreign = t.addStop(other.id, stop(3), 9, NOW)!;
  assert.throws(() => t.updateRemito(r.id, { customer: "Changed", stopId: foreign.id }, 9, NOW), InvalidStopError);
  assert.equal(t.getRemito(r.id)!.customer, "Other", "the failed patch rolled back the whole update");
  assert.equal(count(db, "remito_stops"), 0);
});

test("stopId on a closed trip is rejected and the link is unchanged", () => {
  const { t, db } = mk();
  const trip = open(t);
  const s = t.addStop(trip.id, stop(1), 9, NOW)!;
  const r = t.addRemito(trip.id, { number: "A", customer: "C", stopId: s.id }, 9, NOW)!;
  close(db, trip.id);
  assert.throws(() => t.updateRemito(r.id, { stopId: null }, 9, NOW), TripClosedError);
  assert.equal(t.stopIdOfRemito(r.id), s.id);
});
