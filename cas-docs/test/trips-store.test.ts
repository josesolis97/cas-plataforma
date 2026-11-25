import { test } from "node:test";
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { DocsStore } from "../src/store";
import { DuplicateFileError, TooManyFilesError, TripsStore, TripClosedError, TripOpenExistsError, TripValidationError, MAX_REMITO_FILES } from "../src/trips-store";

const NOW = new Date("2026-10-28T15:00:00Z");
const LATER = new Date("2026-10-28T18:00:00Z");
const START = "2026-10-28T10:00:00.000Z";
const uuid = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;

function mk() {
  const s = new DocsStore(":memory:");
  return { s, t: s.trips, db: (s as unknown as { db: DatabaseSync }).db };
}
const open = (t: ReturnType<typeof mk>["t"], deviceId = 1) => t.open({ deviceId, startedAt: START, userId: 9 }, NOW);
const close = (db: DatabaseSync, id: number) => db.prepare("UPDATE trips SET closed_at = ? WHERE id = ?").run(LATER.toISOString(), id);
const code = (c: string) => (e: unknown) => e instanceof TripValidationError && e.code === c;
const cold = { product: "Vacuna", quantity: 10, tempMin: 2, tempMax: 8 };
const dry = { product: "Caja", quantity: 1 };

test("open creates an open trip with start time and creator; get returns it with no remitos", () => {
  const { t } = mk();
  const trip = t.open({ deviceId: 1, startedAt: START, userId: 9, notes: " ruta norte " }, NOW);
  assert.equal(trip.deviceId, 1);
  assert.equal(trip.startedAt, START);
  assert.equal(trip.closedAt, null);
  assert.equal(trip.createdBy, 9);
  assert.equal(trip.createdAt, NOW.toISOString());
  assert.equal(trip.notes, "ruta norte");
  assert.deepEqual(trip.remitos, []);
  assert.equal(t.get(trip.id)!.id, trip.id);
  assert.equal(t.get(999), null);
  assert.equal(t.deviceIdOf(trip.id), 1);
  assert.equal(t.deviceIdOf(999), null);
});

test("a second open trip on the same device conflicts; another device and a closed trip do not", () => {
  const { t, db } = mk();
  const a = open(t);
  assert.throws(() => open(t), TripOpenExistsError);
  assert.equal(open(t, 2).deviceId, 2);
  close(db, a.id);
  assert.equal(open(t).deviceId, 1);
});

test("list returns the device's trips newest first with remito counts, and nothing for other devices", () => {
  const { t, db } = mk();
  const a = t.open({ deviceId: 1, startedAt: "2026-10-01T08:00:00.000Z", userId: 9 }, NOW);
  close(db, a.id);
  const b = open(t);
  t.addRemito(b.id, { number: "R1", customer: "ACME", lines: [dry] }, 9, NOW);
  open(t, 2);
  const rows = t.list(1);
  assert.deepEqual(rows.map((r) => [r.id, r.remitoCount]), [[b.id, 1], [a.id, 0]]);
  assert.deepEqual(t.list(77), []);
});

test("patchNotes changes notes and stamps updated_*; null clears; closed and missing", () => {
  const { t, db } = mk();
  const trip = open(t);
  const u = t.patchNotes(trip.id, "  nuevo ", 5, LATER)!;
  assert.equal(u.notes, "nuevo");
  assert.equal(u.updatedBy, 5);
  assert.equal(u.updatedAt, LATER.toISOString());
  assert.equal(t.patchNotes(trip.id, null, 5, LATER)!.notes, null);
  assert.equal(t.patchNotes(999, "x", 5, LATER), null);
  close(db, trip.id);
  assert.throws(() => t.patchNotes(trip.id, "x", 5, LATER), TripClosedError);
  assert.equal(t.get(trip.id)!.notes, null);
});

test("remove deletes an open trip with its remitos and returns every file id; closed trips cannot be deleted", () => {
  const { t, db } = mk();
  const trip = open(t);
  const r = t.addRemito(trip.id, { number: "R1", customer: "ACME", lines: [cold, dry] }, 9, NOW)!;
  t.addFile(r.id, { id: uuid(1), name: "a.jpg", mime: "image/jpeg", size: 3 }, 9, NOW);
  t.addFile(r.id, { id: uuid(2), name: "b.jpg", mime: "image/jpeg", size: 3 }, 9, NOW);
  assert.deepEqual(t.remove(trip.id)!.fileIds.sort(), [uuid(1), uuid(2)]);
  assert.equal(t.get(trip.id), null);
  for (const table of ["remitos", "remito_lines", "remito_files"]) {
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n, 0, table);
  }
  assert.equal(t.remove(trip.id), null);

  const closed = open(t);
  close(db, closed.id);
  assert.throws(() => t.remove(closed.id), TripClosedError);
  assert.ok(t.get(closed.id));
});

test("addRemito stores number, customer, destination, notes and ordered lines; cold-chain is derived from the range", () => {
  const { t } = mk();
  const trip = open(t);
  const r = t.addRemito(trip.id, { number: " 0001-123 ", customer: "ACME", destination: "Rosario", notes: "n", lines: [cold, { ...dry, unit: "u", lot: "L1" }] }, 9, NOW)!;
  assert.equal(r.number, "0001-123");
  assert.equal(r.destination, "Rosario");
  assert.deepEqual(r.lines.map((l) => [l.position, l.product, l.quantity, l.tempMin, l.tempMax, l.coldChain, l.unit, l.lot]), [
    [0, "Vacuna", 10, 2, 8, true, null, null],
    [1, "Caja", 1, null, null, false, "u", "L1"],
  ]);
  assert.equal(t.get(trip.id)!.remitos.length, 1);
  assert.equal(t.addRemito(999, { number: "R", customer: "C", lines: [] }, 9, NOW), null);
});

test("a trip holds N remitos and remito numbers are not unique", () => {
  const { t } = mk();
  const trip = open(t);
  t.addRemito(trip.id, { number: "R1", customer: "A", lines: [] }, 9, NOW);
  t.addRemito(trip.id, { number: "R1", customer: "B", lines: [dry] }, 9, NOW);
  assert.deepEqual(t.get(trip.id)!.remitos.map((r) => r.customer), ["A", "B"]);
});

test("line validation: min > max is invalid_range; one-sided range, bad quantity or blank product is invalid_lines", () => {
  const { t } = mk();
  const trip = open(t);
  const add = (line: object) => t.addRemito(trip.id, { number: "R", customer: "C", lines: [line as never] }, 9, NOW);
  assert.throws(() => add({ ...cold, tempMin: 8, tempMax: 2 }), code("invalid_range"));
  assert.throws(() => add({ ...dry, tempMin: 2 }), code("invalid_lines"));
  assert.throws(() => add({ ...dry, tempMax: 8 }), code("invalid_lines"));
  assert.throws(() => add({ ...dry, quantity: 0 }), code("invalid_lines"));
  assert.throws(() => add({ ...dry, product: "  " }), code("invalid_lines"));
  assert.doesNotThrow(() => add({ ...cold, tempMin: 5, tempMax: 5 }));
  assert.throws(() => t.addRemito(trip.id, { number: " ", customer: "C", lines: [] }, 9, NOW), code("invalid_field"));
  assert.throws(() => t.addRemito(trip.id, { number: "R", customer: "", lines: [] }, 9, NOW), code("invalid_field"));
  assert.equal(t.get(trip.id)!.remitos.length, 1, "failed adds persist nothing");
});

test("updateRemito patches fields and replaces lines atomically; a bad line keeps the old ones", () => {
  const { t } = mk();
  const trip = open(t);
  const r = t.addRemito(trip.id, { number: "R1", customer: "A", lines: [cold, dry] }, 9, NOW)!;
  const u = t.updateRemito(r.id, { customer: "B", lines: [{ product: "Otro", quantity: 3 }] }, 5, LATER)!;
  assert.equal(u.customer, "B");
  assert.equal(u.number, "R1");
  assert.equal(u.updatedBy, 5);
  assert.deepEqual(u.lines.map((l) => [l.position, l.product]), [[0, "Otro"]]);

  assert.throws(() => t.updateRemito(r.id, { lines: [dry, { ...cold, tempMin: 9, tempMax: 1 }] }, 5, LATER), code("invalid_range"));
  assert.deepEqual(t.getRemito(r.id)!.lines.map((l) => l.product), ["Otro"]);

  assert.deepEqual(t.updateRemito(r.id, { notes: "solo notas" }, 5, LATER)!.lines.map((l) => l.product), ["Otro"], "lines undefined keeps them");
  assert.deepEqual(t.updateRemito(r.id, { lines: [] }, 5, LATER)!.lines, [], "empty array clears them");
  assert.equal(t.updateRemito(999, { notes: "x" }, 5, LATER), null);
});

test("removeRemito deletes lines and files and returns the file ids", () => {
  const { t, db } = mk();
  const trip = open(t);
  const r = t.addRemito(trip.id, { number: "R1", customer: "A", lines: [cold] }, 9, NOW)!;
  const keep = t.addRemito(trip.id, { number: "R2", customer: "B", lines: [dry] }, 9, NOW)!;
  t.addFile(r.id, { id: uuid(1), name: "a.jpg", mime: "image/jpeg", size: 3 }, 9, NOW);
  t.addFile(keep.id, { id: uuid(2), name: "b.jpg", mime: "image/jpeg", size: 3 }, 9, NOW);
  assert.deepEqual(t.removeRemito(r.id)!.fileIds, [uuid(1)]);
  assert.equal(t.getRemito(r.id), null);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM remito_lines").get() as { n: number }).n, 1);
  assert.deepEqual(t.getRemito(keep.id)!.files.map((f) => f.id), [uuid(2)]);
  assert.equal(t.removeRemito(r.id), null);
});

test("files: attach with metadata, remove returns the id, at most 10 per remito (the cap is per remito)", () => {
  const { t } = mk();
  const trip = open(t);
  const r = t.addRemito(trip.id, { number: "R1", customer: "A", lines: [] }, 9, NOW)!;
  const other = t.addRemito(trip.id, { number: "R2", customer: "B", lines: [] }, 9, NOW)!;
  for (let i = 1; i <= MAX_REMITO_FILES; i++) t.addFile(r.id, { id: uuid(i), name: `${i}.jpg`, mime: "image/jpeg", size: i }, 9, NOW);
  assert.equal(MAX_REMITO_FILES, 10);
  assert.throws(() => t.addFile(r.id, { id: uuid(11), name: "x.jpg", mime: "image/jpeg", size: 1 }, 9, NOW), TooManyFilesError);
  assert.equal(t.getRemito(r.id)!.files.length, 10);
  assert.deepEqual(t.getRemito(r.id)!.files[0], { id: uuid(1), name: "1.jpg", mime: "image/jpeg", size: 1, uploadedAt: NOW.toISOString() });
  assert.doesNotThrow(() => t.addFile(other.id, { id: uuid(11), name: "x.jpg", mime: "image/jpeg", size: 1 }, 9, NOW));
  assert.equal(t.removeFile(r.id, uuid(3)), uuid(3));
  assert.equal(t.removeFile(r.id, uuid(3)), null);
  assert.equal(t.getRemito(r.id)!.files.length, 9);
  assert.equal(t.addFile(999, { id: uuid(12), name: "x", mime: "image/jpeg", size: 1 }, 9, NOW), null);
});

test("a closed trip is immutable: every write is rejected and nothing changes", () => {
  const { t, db } = mk();
  const trip = open(t);
  const r = t.addRemito(trip.id, { number: "R1", customer: "A", lines: [cold] }, 9, NOW)!;
  t.addFile(r.id, { id: uuid(1), name: "a.jpg", mime: "image/jpeg", size: 3 }, 9, NOW);
  close(db, trip.id);
  const closed = (fn: () => unknown) => assert.throws(fn, TripClosedError);
  closed(() => t.addRemito(trip.id, { number: "R2", customer: "B", lines: [] }, 9, LATER));
  closed(() => t.updateRemito(r.id, { customer: "Z", lines: [] }, 9, LATER));
  closed(() => t.removeRemito(r.id));
  closed(() => t.addFile(r.id, { id: uuid(2), name: "b.jpg", mime: "image/jpeg", size: 3 }, 9, LATER));
  closed(() => t.removeFile(r.id, uuid(1)));
  const after = t.getRemito(r.id)!;
  assert.equal(after.customer, "A");
  assert.equal(after.lines.length, 1);
  assert.deepEqual(after.files.map((f) => f.id), [uuid(1)]);
  assert.equal(t.get(trip.id)!.remitos.length, 1);
});

test("a trip can persist the insufficient_coverage verdict and the store reads it back", () => {
  const { t, db } = mk();
  const trip = open(t);
  db.prepare("UPDATE trips SET verdict = ? WHERE id = ?").run("insufficient_coverage", trip.id);
  assert.equal(t.get(trip.id)!.verdict, "insufficient_coverage");
  assert.throws(() => db.prepare("UPDATE trips SET verdict = ? WHERE id = ?").run("bogus", trip.id));
});

test("patchNotes cannot overwrite a trip that gets closed between its check and its write", () => {
  const s = new DocsStore(":memory:");
  const real = (s as unknown as { db: DatabaseSync }).db;
  const trip = open(s.trips);
  // A db whose first trip SELECT closes the trip right after returning the (still open) row: the lost-update window.
  let armed = true;
  const racing = {
    exec: (sql: string) => real.exec(sql),
    prepare: (sql: string) => {
      const st = real.prepare(sql);
      if (!/^SELECT \* FROM trips WHERE id/.test(sql)) return st;
      return {
        get: (...a: never[]) => {
          const row = st.get(...a);
          if (armed) {
            armed = false;
            close(real, trip.id);
          }
          return row;
        },
      };
    },
  } as unknown as DatabaseSync;
  const racy = new TripsStore(racing);
  assert.throws(() => racy.patchNotes(trip.id, "late edit", 5, LATER), TripClosedError);
  assert.equal(s.trips.get(trip.id)!.notes, null);
});

const framed = (verdict: "compliant" | "deviation" = "compliant") => ({
  closedAt: LATER.toISOString(),
  verdict,
  distanceM: 12_500,
  coverage: 0.95,
  snapshot: { summaryJson: '{"positions":3}', lines: [], stops: { minDwellMinutes: 2, mergeGapMinutes: 10, outOfSequence: [], items: [] } },
  snapshotVersion: 1,
});

test("close writes verdict, distance, coverage, frozen snapshot and closer in one step", () => {
  const { t } = mk();
  const trip = open(t);
  t.addRemito(trip.id, { number: "R1", customer: "C", lines: [cold, dry] }, 9, NOW);
  let seen: { product: string; tempMin: number | null }[] = [];
  const done = t.close(trip.id, 7, (lines) => {
    seen = lines;
    return framed();
  })!;
  assert.deepEqual(seen.map((l) => l.product), ["Vacuna", "Caja"]);
  assert.equal(done.closedAt, LATER.toISOString());
  assert.equal(done.closedBy, 7);
  assert.equal(done.verdict, "compliant");
  assert.equal(done.distanceM, 12_500);
  assert.equal(done.coverage, 0.95);
  assert.equal(done.snapshotVersion, 1);
  assert.deepEqual(done.snapshot, { summary: { positions: 3 }, lines: [], stops: { minDwellMinutes: 2, mergeGapMinutes: 10, outOfSequence: [], items: [] } });
});

test("close stores a null distance as NULL, and rejects a second close and a missing trip", () => {
  const { t } = mk();
  const trip = open(t);
  const done = t.close(trip.id, 7, () => ({ ...framed(), distanceM: null }))!;
  assert.equal(done.distanceM, null);
  assert.throws(() => t.close(trip.id, 7, () => framed()), TripClosedError);
  assert.equal(t.close(999, 7, () => framed()), null);
});

test("close writes nothing when the builder throws", () => {
  const { t } = mk();
  const trip = open(t);
  assert.throws(() => t.close(trip.id, 7, () => { throw new Error("boom"); }), /boom/);
  assert.equal(t.get(trip.id)!.closedAt, null);
});

test("a closed trip stays immutable after close", () => {
  const { t } = mk();
  const trip = open(t);
  t.close(trip.id, 7, () => framed());
  assert.throws(() => t.addRemito(trip.id, { number: "R", customer: "C" }, 9, NOW), TripClosedError);
  assert.throws(() => t.remove(trip.id), TripClosedError);
});

test("files: a duplicate file id is a typed error and writes nothing", () => {
  const { t } = mk();
  const trip = open(t);
  const a = t.addRemito(trip.id, { number: "R1", customer: "A", lines: [] }, 9, NOW)!;
  const b = t.addRemito(trip.id, { number: "R2", customer: "B", lines: [] }, 9, NOW)!;
  t.addFile(a.id, { id: uuid(1), name: "a.jpg", mime: "image/jpeg", size: 1 }, 9, NOW);
  assert.throws(() => t.addFile(b.id, { id: uuid(1), name: "b.jpg", mime: "image/jpeg", size: 1 }, 9, NOW), DuplicateFileError);
  assert.equal(t.getRemito(b.id)!.files.length, 0);
});

test("files: checkAttachable refuses a closed trip and a full remito before any bytes are stored", () => {
  const { t, db } = mk();
  const trip = open(t);
  const r = t.addRemito(trip.id, { number: "R1", customer: "A", lines: [] }, 9, NOW)!;
  assert.equal(t.checkAttachable(r.id), true);
  assert.equal(t.checkAttachable(999), false);
  for (let i = 1; i <= MAX_REMITO_FILES; i++) t.addFile(r.id, { id: uuid(i), name: `${i}.jpg`, mime: "image/jpeg", size: i }, 9, NOW);
  assert.throws(() => t.checkAttachable(r.id), TooManyFilesError);
  close(db, trip.id);
  assert.throws(() => t.checkAttachable(r.id), TripClosedError);
});

test("files: getFile finds a file only under its own remito, closed trip or not", () => {
  const { t, db } = mk();
  const trip = open(t);
  const a = t.addRemito(trip.id, { number: "R1", customer: "A", lines: [] }, 9, NOW)!;
  const b = t.addRemito(trip.id, { number: "R2", customer: "B", lines: [] }, 9, NOW)!;
  t.addFile(a.id, { id: uuid(1), name: "a.jpg", mime: "image/jpeg", size: 1 }, 9, NOW);
  close(db, trip.id);
  assert.deepEqual(t.getFile(a.id, uuid(1)), { id: uuid(1), name: "a.jpg", mime: "image/jpeg", size: 1, uploadedAt: NOW.toISOString() });
  assert.equal(t.getFile(b.id, uuid(1)), null);
  assert.equal(t.getFile(a.id, uuid(2)), null);
});
