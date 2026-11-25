import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { DocsStore } from "../src/store";
import type { NewOutbox } from "../src/alert-store";

const NOW = new Date("2026-10-28T15:00:00Z");
const START = "2026-10-28T10:00:00.000Z";
const T0 = "2026-10-28T15:00:00.000Z";
const T1 = "2026-10-28T15:05:00.000Z";
const T2 = "2026-10-28T15:10:00.000Z";

const cold = (product: string, tempMin = 2, tempMax = 8, lot?: string) => ({ product, quantity: 10, tempMin, tempMax, ...(lot ? { lot } : {}) });
const dry = { product: "Caja", quantity: 1 };

function mk() {
  const s = new DocsStore(":memory:");
  return { s, a: s.alerts, db: (s as unknown as { db: DatabaseSync }).db };
}
const openTrip = (s: DocsStore, deviceId: number, remitos: { number: string; lines: object[] }[]) => {
  const trip = s.trips.open({ deviceId, startedAt: START, userId: 9 }, NOW);
  for (const r of remitos) s.trips.addRemito(trip.id, { number: r.number, customer: "ACME", lines: r.lines as never }, 9, NOW);
  return trip;
};
const closeTrip = (db: DatabaseSync, id: number) => db.prepare("UPDATE trips SET closed_at = ? WHERE id = ?").run(T1, id);
const row = (tripId: number, key: string, over: Partial<NewOutbox> = {}): NewOutbox => ({
  tripId,
  episodeSeq: 1,
  dedupeKey: key,
  kind: "excursion",
  recipients: ["a@x.com", "b@y.com"],
  subject: "subject",
  body: "body",
  createdAt: T0,
  nextAttemptAt: T0,
  ...over,
});

test("openTripsForAlerts returns open cold-chain trips with their cold lines and every remito, null state when none saved", () => {
  const { s, a } = mk();
  const trip = openTrip(s, 1, [
    { number: "R1", lines: [cold("Vacuna", 2, 8, "L1"), dry] },
    { number: "R2", lines: [dry] },
    { number: "R3", lines: [cold("Helado", -25, -15)] },
  ]);

  const out = a.openTripsForAlerts();

  assert.equal(out.length, 1);
  const t = out[0]!;
  assert.equal(t.id, trip.id);
  assert.equal(t.deviceId, 1);
  assert.equal(t.startedAt, START);
  assert.equal(t.state, null);
  assert.deepEqual(t.remitos.map((r) => r.number), ["R1", "R2", "R3"]);
  assert.deepEqual(
    t.coldLines.map((l) => [l.remitoNumber, l.product, l.lot, l.tempMin, l.tempMax]),
    [["R1", "Vacuna", "L1", 2, 8], ["R3", "Helado", null, -25, -15]],
  );
});

test("openTripsForAlerts carries the trip notes and each remito customer for the template", () => {
  const { s, a } = mk();
  const trip = s.trips.open({ deviceId: 1, startedAt: START, userId: 9, notes: "Llamar antes de descargar" } as never, NOW);
  s.trips.addRemito(trip.id, { number: "R1", customer: "Farmacia Norte", lines: [cold("Vacuna")] as never }, 9, NOW);
  s.trips.addRemito(trip.id, { number: "R2", customer: "Clinica Sur", lines: [dry] as never }, 9, NOW);
  const bare = s.trips.open({ deviceId: 2, startedAt: START, userId: 9 }, NOW);
  s.trips.addRemito(bare.id, { number: "R3", customer: "ACME", lines: [cold("Vacuna")] as never }, 9, NOW);

  const out = a.openTripsForAlerts();

  assert.equal(out[0]!.notes, "Llamar antes de descargar");
  assert.deepEqual(out[0]!.remitos, [{ id: out[0]!.remitos[0]!.id, number: "R1", customer: "Farmacia Norte" }, { id: out[0]!.remitos[1]!.id, number: "R2", customer: "Clinica Sur" }]);
  assert.equal(out[1]!.notes, null);
});

test("a state row with invalid JSON does not abort the read: the trip is returned flagged stateInvalid (PR1 review)", () => {
  const { s, a, db } = mk();
  const bad = openTrip(s, 1, [{ number: "R1", lines: [cold("Vacuna")] }]);
  const good = openTrip(s, 2, [{ number: "R2", lines: [cold("Vacuna")] }]);
  a.upsertState(good.id, { v: 1, phase: "normal" }, T0);
  db.prepare("INSERT INTO trip_alert_state(trip_id, state, updated_at) VALUES (?, ?, ?)").run(bad.id, "{not json", T0);

  const out = a.openTripsForAlerts();

  assert.deepEqual(out.map((t) => [t.id, t.stateInvalid]), [[bad.id, true], [good.id, false]]);
  assert.equal(out[0]!.state, null);
  assert.deepEqual(out[1]!.state, { v: 1, phase: "normal" });
});

test("openTripsForAlerts skips closed trips and open trips whose lines are all dry (S23)", () => {
  const { s, a, db } = mk();
  const closed = openTrip(s, 1, [{ number: "R1", lines: [cold("Vacuna")] }]);
  closeTrip(db, closed.id);
  openTrip(s, 2, [{ number: "R2", lines: [dry] }]);
  const live = openTrip(s, 3, [{ number: "R3", lines: [cold("Vacuna")] }]);

  assert.deepEqual(a.openTripsForAlerts().map((t) => t.id), [live.id]);
});

test("an open trip edited to no cold lines is still returned while it has a state row, with empty coldLines (R9)", () => {
  const { s, a } = mk();
  const trip = openTrip(s, 1, [{ number: "R1", lines: [dry] }]);
  assert.deepEqual(a.openTripsForAlerts(), []);

  a.upsertState(trip.id, { v: 1, phase: "excursion" }, T0);

  const out = a.openTripsForAlerts();
  assert.equal(out.length, 1);
  assert.deepEqual(out[0]!.coldLines, []);
  assert.deepEqual(out[0]!.state, { v: 1, phase: "excursion" });
});

test("orphanStateTripIds lists states of closed or deleted trips and never of open ones", () => {
  const { s, a, db } = mk();
  const open = openTrip(s, 1, [{ number: "R1", lines: [cold("Vacuna")] }]);
  const closed = openTrip(s, 2, [{ number: "R2", lines: [cold("Vacuna")] }]);
  const deleted = openTrip(s, 3, [{ number: "R3", lines: [cold("Vacuna")] }]);
  for (const t of [open, closed, deleted]) a.upsertState(t.id, { v: 1 }, T0);
  a.upsertState(999, { v: 1 }, T0);
  closeTrip(db, closed.id);
  s.trips.remove(deleted.id);

  assert.deepEqual(a.orphanStateTripIds().sort((x, y) => x - y), [closed.id, deleted.id, 999].sort((x, y) => x - y));
});

test("state upsert inserts then replaces, getState round-trips JSON, deleteState removes it", () => {
  const { a } = mk();
  assert.equal(a.getState(5), null);

  a.upsertState(5, { v: 1, phase: "pending", since: 100 }, T0);
  assert.deepEqual(a.getState(5), { v: 1, phase: "pending", since: 100 });

  a.upsertState(5, { v: 1, phase: "excursion", counted: 2 }, T1);
  assert.deepEqual(a.getState(5), { v: 1, phase: "excursion", counted: 2 });
  assert.equal(a.getState(6), null);

  a.deleteState(5);
  assert.equal(a.getState(5), null);
});

test("enqueue inserts a row and refuses a repeated dedupe_key without a second row (R10)", () => {
  const { a } = mk();

  assert.equal(a.enqueue(row(1, "1:1:excursion:0")), true);
  assert.equal(a.enqueue(row(1, "1:1:excursion:0", { subject: "other" })), false);
  assert.equal(a.enqueue(row(1, "1:1:excursion_repeat:1", { kind: "excursion_repeat" })), true);

  const rows = a.outboxForTrip(1);
  assert.deepEqual(rows.map((r) => [r.dedupeKey, r.kind, r.subject, r.attempts]), [
    ["1:1:excursion:0", "excursion", "subject", 0],
    ["1:1:excursion_repeat:1", "excursion_repeat", "subject", 0],
  ]);
  assert.deepEqual(rows[0]!.recipients, ["a@x.com", "b@y.com"]);
});

test("dueOutbox returns only rows whose next_attempt_at has passed, ordered by id across trips", () => {
  const { a } = mk();
  a.enqueue(row(2, "2:1:excursion:0", { nextAttemptAt: T0 }));
  a.enqueue(row(1, "1:1:excursion:0", { nextAttemptAt: T2 }));
  a.enqueue(row(1, "1:1:excursion_recovered:1", { kind: "excursion_recovered", nextAttemptAt: T1 }));

  assert.deepEqual(a.dueOutbox(T0).map((r) => r.dedupeKey), ["2:1:excursion:0"]);
  assert.deepEqual(a.dueOutbox(T1).map((r) => r.dedupeKey), ["2:1:excursion:0", "1:1:excursion_recovered:1"]);
  assert.deepEqual(a.dueOutbox(T2).map((r) => r.dedupeKey), ["2:1:excursion:0", "1:1:excursion:0", "1:1:excursion_recovered:1"]);
});

test("recordFailure bumps attempts and reschedules; deleteOutbox, deleteTripOutbox and deleteEpisodeOutbox remove only their scope", () => {
  const { a } = mk();
  a.enqueue(row(1, "1:1:excursion:0"));
  a.enqueue(row(1, "1:2:excursion:0", { episodeSeq: 2 }));
  a.enqueue(row(2, "2:1:excursion:0"));
  const first = a.outboxForTrip(1)[0]!;

  a.recordFailure(first.id, 3, T2);
  const after = a.outboxForTrip(1)[0]!;
  assert.equal(after.attempts, 3);
  assert.equal(after.nextAttemptAt, T2);

  a.deleteEpisodeOutbox(1, 1);
  assert.deepEqual(a.outboxForTrip(1).map((r) => r.dedupeKey), ["1:2:excursion:0"]);

  a.deleteOutbox(a.outboxForTrip(1)[0]!.id);
  assert.deepEqual(a.outboxForTrip(1), []);
  assert.equal(a.outboxForTrip(2).length, 1);

  a.enqueue(row(2, "2:1:excursion_repeat:1", { kind: "excursion_repeat" }));
  a.deleteTripOutbox(2);
  assert.deepEqual(a.outboxForTrip(2), []);
});

test("isTripOpen is true only for an existing trip without closed_at", () => {
  const { s, a, db } = mk();
  const t = openTrip(s, 1, [{ number: "R1", lines: [cold("Vacuna")] }]);
  assert.equal(a.isTripOpen(t.id), true);
  assert.equal(a.isTripOpen(999), false);
  closeTrip(db, t.id);
  assert.equal(a.isTripOpen(t.id), false);
});

test("tx commits every write together and rolls all of them back when the callback throws", () => {
  const { a } = mk();

  assert.equal(
    a.tx(() => {
      a.upsertState(1, { v: 1 }, T0);
      a.enqueue(row(1, "1:1:excursion:0"));
      return "done";
    }),
    "done",
  );
  assert.deepEqual(a.getState(1), { v: 1 });

  assert.throws(
    () =>
      a.tx(() => {
        a.upsertState(1, { v: 2 }, T1);
        a.enqueue(row(1, "1:1:excursion_repeat:1", { kind: "excursion_repeat" }));
        throw new Error("boom");
      }),
    /boom/,
  );
  assert.deepEqual(a.getState(1), { v: 1 });
  assert.deepEqual(a.outboxForTrip(1).map((r) => r.dedupeKey), ["1:1:excursion:0"]);
});

test("state and outbox survive closing and reopening the database file (S15)", () => {
  const dir = mkdtempSync(join(tmpdir(), "alert-store-"));
  try {
    const path = join(dir, "docs.db");
    const first = new DocsStore(path);
    first.alerts.upsertState(4, { v: 1, phase: "excursion", counted: 3, alertSent: true }, T0);
    first.alerts.enqueue(row(4, "4:1:excursion_repeat:3", { kind: "excursion_repeat" }));
    first.close();

    const second = new DocsStore(path);
    assert.deepEqual(second.alerts.getState(4), { v: 1, phase: "excursion", counted: 3, alertSent: true });
    assert.deepEqual(second.alerts.outboxForTrip(4).map((r) => r.dedupeKey), ["4:1:excursion_repeat:3"]);
    assert.equal(second.alerts.enqueue(row(4, "4:1:excursion_repeat:3")), false);
    second.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
