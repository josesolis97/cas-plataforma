import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { MIGRATIONS, migrate } from "../src/migrations";

const T = "2026-10-28T10:00:00.000Z";
const version = (db: DatabaseSync) => (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
const names = (db: DatabaseSync, type: string) =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%' ORDER BY name").all(type) as { name: string }[]).map((r) => r.name);
const count = (db: DatabaseSync, table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

function v2db(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(MIGRATIONS[0]!);
  db.exec(MIGRATIONS[1]!);
  db.exec("PRAGMA user_version = 2");
  return db;
}

test("a v2 database migrates to v3 keeping its rows and adding the stop tables, indexes and triggers", () => {
  const db = v2db();
  db.prepare("INSERT INTO trips(device_id, started_at, created_at) VALUES (1, ?, ?)").run(T, T);
  db.prepare("INSERT INTO remitos(trip_id, number, customer, created_at) VALUES (1, 'R1', 'ACME', ?)").run(T);

  migrate(db);

  assert.equal(MIGRATIONS.length, 3);
  assert.equal(version(db), 3);
  assert.equal(count(db, "trips"), 1);
  assert.equal(count(db, "remitos"), 1);
  assert.deepEqual(names(db, "table").filter((n) => n.endsWith("stops")), ["remito_stops", "trip_stops"]);
  assert.ok(names(db, "index").includes("trip_stops_trip"));
  assert.equal(names(db, "trigger").length, 3);
});

test("every statement of step 3 is IF NOT EXISTS", () => {
  const stmts = MIGRATIONS[2]!.split(";").map((s) => s.trim()).filter(Boolean);
  for (const s of stmts) {
    if (/^CREATE\s+TRIGGER|^CREATE\s+TABLE|^CREATE\s+(UNIQUE\s+)?INDEX/i.test(s)) assert.match(s, /IF NOT EXISTS/i, s.slice(0, 60));
  }
});

test("re-applying step 3 after a rollback to user_version 2 is idempotent and keeps stop data", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  migrate(db);
  db.prepare("INSERT INTO trips(device_id, started_at, created_at) VALUES (1, ?, ?)").run(T, T);
  db.prepare("INSERT INTO trip_stops(trip_id, position, geofence_id, name, area, shape, added_at) VALUES (1, 0, 5, 'A', 'CIRCLE (1 2, 30)', 'circle', ?)").run(T);
  db.exec("PRAGMA user_version = 2");

  migrate(db);

  assert.equal(version(db), 3);
  assert.equal(count(db, "trip_stops"), 1);
  assert.equal(names(db, "trigger").length, 3);
});

test("trip_stops: unique geofence per trip, shape CHECK allows NULL for unsupported areas", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.prepare("INSERT INTO trips(device_id, started_at, created_at) VALUES (1, ?, ?)").run(T, T);
  const ins = db.prepare("INSERT INTO trip_stops(trip_id, position, geofence_id, name, area, shape, added_at) VALUES (1, ?, ?, 'A', 'X', ?, ?)");
  ins.run(0, 5, null, T);
  assert.throws(() => ins.run(1, 5, "circle", T), /UNIQUE/);
  assert.throws(() => ins.run(1, 6, "square", T), /CHECK/);
  ins.run(1, 6, "polygon", T);
});

test("remito_stops: one stop per remito, and the trigger refuses a stop of another trip (insert and update)", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  migrate(db);
  const trip = db.prepare("INSERT INTO trips(device_id, started_at, created_at) VALUES (?, ?, ?)");
  trip.run(1, T, T);
  trip.run(2, T, T);
  db.prepare("INSERT INTO remitos(trip_id, number, customer, created_at) VALUES (1, 'R1', 'ACME', ?)").run(T);
  const stop = db.prepare("INSERT INTO trip_stops(trip_id, position, geofence_id, name, area, shape, added_at) VALUES (?, 0, ?, 'A', 'X', 'circle', ?)");
  stop.run(1, 5, T);
  stop.run(2, 5, T);
  const link = db.prepare("INSERT INTO remito_stops(remito_id, stop_id) VALUES (?, ?)");

  assert.throws(() => link.run(1, 2), /remito_stop_trip_mismatch/);
  link.run(1, 1);
  assert.throws(() => link.run(1, 1), /UNIQUE|PRIMARY/);
  assert.throws(() => db.prepare("UPDATE remito_stops SET stop_id = 2 WHERE remito_id = 1").run(), /remito_stop_trip_mismatch/);
  assert.throws(() => link.run(99, 1), /FOREIGN KEY|remito_stop_trip_mismatch/);
});
