import { test } from "node:test";
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { DocsStore } from "../src/store";
import type { NewStopOutbox } from "../src/stop-alert-store";

const NOW = new Date("2026-10-28T15:00:00Z");
const START = "2026-10-28T10:00:00.000Z";
const T0 = "2026-10-28T15:00:00.000Z";
const T1 = "2026-10-28T15:05:00.000Z";

function mk() {
  const s = new DocsStore(":memory:");
  return { s, a: s.stopAlerts, db: (s as unknown as { db: DatabaseSync }).db };
}
const openTrip = (s: DocsStore, deviceId = 1) => s.trips.open({ deviceId, startedAt: START, userId: 9 }, NOW);
const closeTrip = (db: DatabaseSync, id: number) => db.prepare("UPDATE trips SET closed_at = ? WHERE id = ?").run(T1, id);
const row = (tripId: number, key: string, over: Partial<NewStopOutbox> = {}): NewStopOutbox => ({
  tripId,
  stopId: 5,
  dedupeKey: key,
  kind: "stop_arrival",
  recipients: ["a@x.com"],
  subject: "subject",
  body: "body",
  createdAt: T0,
  nextAttemptAt: T0,
  ...over,
});
const outboxCount = (db: DatabaseSync) => (db.prepare("SELECT COUNT(*) AS n FROM trip_stop_outbox").get() as { n: number }).n;

test("readState is null/valid when no row exists and returns the parsed state once saved", () => {
  const { s, a } = mk();
  const t = openTrip(s);
  assert.deepEqual(a.readState(t.id), { state: null, invalid: false });

  a.upsert(t.id, { v: 1, marks: {} }, { stops: [] }, T0);

  assert.deepEqual(a.readState(t.id), { state: { v: 1, marks: {} }, invalid: false });
});

test("upsert overwrites state and progress and bumps updated_at", () => {
  const { s, a, db } = mk();
  const t = openTrip(s);
  a.upsert(t.id, { n: 1 }, { p: 1 }, T0);
  a.upsert(t.id, { n: 2 }, { p: 2 }, T1);

  assert.deepEqual(a.readState(t.id).state, { n: 2 });
  assert.deepEqual(a.progressFor([t.id]).get(t.id), { progress: { p: 2 }, updatedAt: T1 });
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM trip_stop_alert_state").get() as { n: number }).n, 1);
});

test("upsert with progress undefined keeps the previous progress (catch-up must not regress it) and stores none when there was none", () => {
  const { s, a } = mk();
  const t = openTrip(s);
  const u = openTrip(s, 2);
  a.upsert(t.id, { n: 1 }, { inside: true }, T0);
  a.upsert(t.id, { n: 2 }, undefined, T1);
  a.upsert(u.id, { n: 1 }, undefined, T0);

  assert.deepEqual(a.readState(t.id).state, { n: 2 });
  assert.deepEqual(a.progressFor([t.id, u.id]).get(t.id), { progress: { inside: true }, updatedAt: T0 });
  assert.equal(a.progressFor([u.id]).has(u.id), false);
  assert.deepEqual(a.readState(u.id).state, { n: 1 });
});

test("progressFor returns only the requested trips and an empty map for no ids", () => {
  const { s, a } = mk();
  const t = openTrip(s);
  const u = openTrip(s, 2);
  a.upsert(t.id, {}, { a: 1 }, T0);
  a.upsert(u.id, {}, { b: 2 }, T0);

  assert.deepEqual([...a.progressFor([t.id]).keys()], [t.id]);
  assert.equal(a.progressFor([]).size, 0);
  assert.equal(a.progressFor([999]).size, 0);
});

test("invalid state JSON is signalled and never reset", () => {
  const { s, a, db } = mk();
  const t = openTrip(s);
  db.prepare("INSERT INTO trip_stop_alert_state(trip_id, state, progress, updated_at) VALUES (?, '{not json', 'null', ?)").run(t.id, T0);

  assert.deepEqual(a.readState(t.id), { state: null, invalid: true });
  assert.equal((db.prepare("SELECT state FROM trip_stop_alert_state WHERE trip_id = ?").get(t.id) as { state: string }).state, "{not json");
});

test("enqueue is INSERT OR IGNORE on dedupe_key: the same key twice leaves one row", () => {
  const { s, a, db } = mk();
  const t = openTrip(s);

  assert.equal(a.enqueue(row(t.id, "stop:1:5:arrival")), true);
  assert.equal(a.enqueue(row(t.id, "stop:1:5:arrival", { subject: "other" })), false);
  assert.equal(a.enqueue(row(t.id, "stop:1:5:departure", { kind: "stop_departure" })), true);

  assert.equal(outboxCount(db), 2);
  assert.equal((db.prepare("SELECT subject FROM trip_stop_outbox WHERE dedupe_key = 'stop:1:5:arrival'").get() as { subject: string }).subject, "subject");
});

test("discardOrphans removes state and outbox of closed and deleted trips, keeping open ones, and returns the trip ids", () => {
  const { s, a, db } = mk();
  const open = openTrip(s, 1);
  const closed = openTrip(s, 2);
  const deleted = openTrip(s, 3);
  for (const t of [open, closed, deleted]) {
    a.upsert(t.id, {}, {}, T0);
    a.enqueue(row(t.id, `stop:${t.id}:5:arrival`));
  }
  closeTrip(db, closed.id);
  db.prepare("DELETE FROM trips WHERE id = ?").run(deleted.id);

  assert.deepEqual(a.discardOrphans(), [closed.id, deleted.id]);

  assert.deepEqual(a.readState(open.id).state, {});
  assert.deepEqual(a.readState(closed.id), { state: null, invalid: false });
  assert.deepEqual(a.readState(deleted.id), { state: null, invalid: false });
  assert.equal(outboxCount(db), 1);
  assert.deepEqual(a.discardOrphans(), []);
});

test("tx rolls back every write when the callback throws", () => {
  const { s, a, db } = mk();
  const t = openTrip(s);

  assert.throws(() =>
    a.tx(() => {
      a.upsert(t.id, { n: 1 }, {}, T0);
      a.enqueue(row(t.id, "stop:1:5:arrival"));
      throw new Error("boom");
    }),
  /boom/);

  assert.equal(a.readState(t.id).state, null);
  assert.equal(outboxCount(db), 0);
});

test("a trip that keeps catching up (progress undefined) rotates behind the others instead of starving them", () => {
  const { s, a } = mk();
  const t1 = openTrip(s);
  const t2 = openTrip(s, 2);
  for (const t of [t1, t2]) s.trips.addStop(t.id, { geofenceId: 1, name: "S", area: "CIRCLE (-34.6 -58.4, 100)", shape: "circle" }, 9, NOW);
  const order = () => a.openTripsForStops().map((t) => t.id);

  // both never evaluated: by id
  assert.deepEqual(order(), [t1.id, t2.id]);
  a.upsert(t1.id, { n: 1 }, undefined, T0);
  a.upsert(t2.id, { n: 1 }, undefined, T1);
  assert.deepEqual(order(), [t1.id, t2.id]);

  // t1 is still catching up and is saved again: it must now sort after t2
  a.upsert(t1.id, { n: 2 }, undefined, "2026-10-28T15:10:00.000Z");
  assert.deepEqual(order(), [t2.id, t1.id]);
});

test("catching-up writes keep the progress and its timestamp honest (the timestamp only moves with progress writes)", () => {
  const { s, a } = mk();
  const t = openTrip(s);
  a.upsert(t.id, { n: 1 }, { inside: true }, T0);
  a.upsert(t.id, { n: 2 }, undefined, T1);
  assert.deepEqual(a.progressFor([t.id]).get(t.id), { progress: { inside: true }, updatedAt: T0 });
  a.upsert(t.id, { n: 3 }, { inside: false }, "2026-10-28T15:10:00.000Z");
  assert.deepEqual(a.progressFor([t.id]).get(t.id), { progress: { inside: false }, updatedAt: "2026-10-28T15:10:00.000Z" });
});

test("openTripsForStops carries the stop name and the remitos linked to each stop (for the email)", () => {
  const { s, a } = mk();
  const t = openTrip(s);
  const north = s.trips.addStop(t.id, { geofenceId: 1, name: "Norte", area: "CIRCLE (-34.6 -58.4, 100)", shape: "circle" }, 9, NOW)!;
  s.trips.addStop(t.id, { geofenceId: 2, name: "Sur", area: "CIRCLE (-34.7 -58.4, 100)", shape: "circle" }, 9, NOW);
  s.trips.addRemito(t.id, { number: "R2", customer: "Beta", lines: [{ product: "Caja", quantity: 1 }] as never, stopId: north.id }, 9, NOW);
  s.trips.addRemito(t.id, { number: "R1", customer: "Alfa", lines: [{ product: "Caja", quantity: 1 }] as never, stopId: north.id }, 9, NOW);
  s.trips.addRemito(t.id, { number: "R3", customer: "Gamma", lines: [{ product: "Caja", quantity: 1 }] as never }, 9, NOW);

  const [trip] = a.openTripsForStops();

  assert.deepEqual(trip!.stops.map((p) => [p.name, p.remitos]), [
    ["Norte", [{ number: "R2", customer: "Beta" }, { number: "R1", customer: "Alfa" }]],
    ["Sur", []],
  ]);
});

test("stop outbox: due rows in id order, per-trip order, failure bookkeeping, delete and isTripOpen", () => {
  const { s, a, db } = mk();
  const t = openTrip(s);
  a.enqueue(row(t.id, "k1"));
  a.enqueue(row(t.id, "k2", { kind: "stop_departure", nextAttemptAt: T1 }));

  const due = a.dueOutbox(T0);
  assert.deepEqual(due.map((r) => [r.dedupeKey, r.kind, r.recipients, r.attempts]), [["k1", "stop_arrival", ["a@x.com"], 0]]);
  assert.deepEqual(a.outboxForTrip(t.id).map((r) => r.dedupeKey), ["k1", "k2"]);

  a.recordFailure(due[0]!.id, 2, T1);
  assert.deepEqual(a.dueOutbox(T0), []);
  assert.equal(a.dueOutbox(T1)[0]!.attempts, 2);

  assert.equal(a.isTripOpen(t.id), true);
  closeTrip(db, t.id);
  assert.equal(a.isTripOpen(t.id), false);
  assert.equal(a.isTripOpen(9999), false);

  a.deleteOutbox(due[0]!.id);
  assert.equal(outboxCount(db), 1);
});

test("discardPendingOutbox deletes every pending stop mail and returns the row count", () => {
  const { s, a, db } = mk();
  const t = openTrip(s);
  const u = openTrip(s, 2);
  a.enqueue(row(t.id, "k1"));
  a.enqueue(row(t.id, "k2", { kind: "stop_departure" }));
  a.enqueue(row(u.id, "k3"));

  assert.equal(a.discardPendingOutbox(), 3);
  assert.equal(outboxCount(db), 0);
  assert.equal(a.discardPendingOutbox(), 0);
});

test("discardStaleOutbox deletes only the rows whose stop is no longer in the plan of their trip and returns trip and stop ids", () => {
  const { s, a, db } = mk();
  const t = s.trips.open({ deviceId: 1, startedAt: START, userId: 9, stops: [{ geofenceId: 1, name: "A", area: "CIRCLE (-34.6 -58.38, 100)", shape: null }, { geofenceId: 2, name: "B", area: "CIRCLE (-34.7 -58.38, 100)", shape: null }] } as never, NOW);
  const [a1, b1] = t.stops;
  a.enqueue(row(t.id, "kA", { stopId: a1!.id }));
  a.enqueue(row(t.id, "kB", { stopId: b1!.id }));
  db.prepare("DELETE FROM trip_stops WHERE id = ?").run(b1!.id);

  assert.deepEqual(a.discardStaleOutbox(), [{ tripId: t.id, stopId: b1!.id }]);
  assert.deepEqual(a.outboxForTrip(t.id).map((r) => r.dedupeKey), ["kA"]);
  assert.deepEqual(a.discardStaleOutbox(), []);
});
