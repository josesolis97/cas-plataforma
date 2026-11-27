import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { MIGRATIONS, migrate } from "../src/migrations";

const T = "2026-10-28T10:00:00.000Z";
const version = (db: DatabaseSync) => (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
const names = (db: DatabaseSync, type: string) =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%' ORDER BY name").all(type) as { name: string }[]).map((r) => r.name);
const count = (db: DatabaseSync, table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

function v3db(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const step of MIGRATIONS.slice(0, 3)) db.exec(step);
  db.exec("PRAGMA user_version = 3");
  return db;
}

const outbox = (db: DatabaseSync, key: string, kind = "excursion") =>
  db
    .prepare("INSERT INTO trip_alert_outbox(trip_id, episode_seq, dedupe_key, kind, recipients, subject, body, created_at, next_attempt_at) VALUES (1, 1, ?, ?, 'a@x.com', 's', 'b', ?, ?)")
    .run(key, kind, T, T);

test("a v3 database migrates to v4 keeping its rows and adding the alert state and outbox tables", () => {
  const db = v3db();
  db.prepare("INSERT INTO trips(device_id, started_at, created_at) VALUES (1, ?, ?)").run(T, T);

  migrate(db);

  assert.equal(MIGRATIONS.length, 5);
  assert.equal(version(db), 5);
  assert.equal(count(db, "trips"), 1);
  assert.deepEqual(names(db, "table").filter((n) => n.startsWith("trip_alert")), ["trip_alert_outbox", "trip_alert_state"]);
  assert.ok(names(db, "index").includes("trip_alert_outbox_trip"));
});

test("every statement of step 4 is IF NOT EXISTS", () => {
  const stmts = MIGRATIONS[3]!.split(";").map((s) => s.trim()).filter(Boolean);
  assert.equal(stmts.length, 3);
  for (const s of stmts) assert.match(s, /^CREATE\s+(TABLE|INDEX)\s+IF NOT EXISTS/i, s.slice(0, 60));
});

test("re-applying step 4 after a rollback to user_version 3 is idempotent and keeps alert data", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.prepare("INSERT INTO trip_alert_state(trip_id, state, updated_at) VALUES (7, '{\"v\":1}', ?)").run(T);
  outbox(db, "7:1:excursion:0");
  db.exec("PRAGMA user_version = 3");

  migrate(db);

  assert.equal(version(db), 5);
  assert.equal(count(db, "trip_alert_state"), 1);
  assert.equal(count(db, "trip_alert_outbox"), 1);
});

test("outbox: dedupe_key is unique, kind is constrained and attempts default to 0", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  outbox(db, "1:1:excursion:0");
  assert.throws(() => outbox(db, "1:1:excursion:0"), /UNIQUE/);
  assert.throws(() => outbox(db, "1:1:bogus:0", "bogus"), /CHECK/);
  assert.equal((db.prepare("SELECT attempts FROM trip_alert_outbox").get() as { attempts: number }).attempts, 0);
});

test("alert tables have no foreign key to trips, so a trip with alert rows can still be deleted", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  migrate(db);
  db.prepare("INSERT INTO trips(device_id, started_at, created_at) VALUES (1, ?, ?)").run(T, T);
  db.prepare("INSERT INTO trip_alert_state(trip_id, state, updated_at) VALUES (1, '{}', ?)").run(T);
  outbox(db, "1:1:excursion:0");

  db.prepare("DELETE FROM trips WHERE id = 1").run();

  assert.equal(count(db, "trips"), 0);
  assert.equal(count(db, "trip_alert_state"), 1);
});

const stopOutbox = (db: DatabaseSync, key: string, kind = "stop_arrival") =>
  db
    .prepare("INSERT INTO trip_stop_outbox(trip_id, stop_id, dedupe_key, kind, recipients, subject, body, created_at, next_attempt_at) VALUES (1, 2, ?, ?, 'a@x.com', 's', 'b', ?, ?)")
    .run(key, kind, T, T);

test("step 5 adds the stop alert state and outbox tables plus the trip index", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);

  assert.equal(version(db), 5);
  assert.deepEqual(names(db, "table").filter((n) => n.startsWith("trip_stop_")).filter((n) => n !== "trip_stops"), ["trip_stop_alert_state", "trip_stop_outbox"]);
  assert.ok(names(db, "index").includes("trip_stop_outbox_trip"));
});

test("every statement of step 5 is IF NOT EXISTS", () => {
  const stmts = MIGRATIONS[4]!.split(";").map((s) => s.trim()).filter(Boolean);
  assert.equal(stmts.length, 3);
  for (const s of stmts) assert.match(s, /^CREATE\s+(TABLE|INDEX)\s+IF NOT EXISTS/i, s.slice(0, 60));
});

test("stop outbox: dedupe_key is unique, kind is constrained and attempts default to 0", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  stopOutbox(db, "stop:1:2:arrival");
  assert.throws(() => stopOutbox(db, "stop:1:2:arrival"), /UNIQUE/);
  assert.throws(() => stopOutbox(db, "stop:1:2:bogus", "excursion"), /CHECK/);
  stopOutbox(db, "stop:1:2:departure", "stop_departure");
  assert.equal((db.prepare("SELECT attempts FROM trip_stop_outbox").get() as { attempts: number }).attempts, 0);
});

test("re-applying step 5 after a rollback to user_version 4 is idempotent and keeps stop alert data", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.prepare("INSERT INTO trip_stop_alert_state(trip_id, state, progress, updated_at) VALUES (7, '{\"v\":1}', '{}', ?)").run(T);
  stopOutbox(db, "stop:7:2:arrival");
  db.exec("PRAGMA user_version = 4");

  migrate(db);

  assert.equal(version(db), 5);
  assert.equal(count(db, "trip_stop_alert_state"), 1);
  assert.equal(count(db, "trip_stop_outbox"), 1);
});

test("stop alert tables have no foreign key to trips, so a trip with stop alert rows can still be deleted", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  migrate(db);
  db.prepare("INSERT INTO trips(device_id, started_at, created_at) VALUES (1, ?, ?)").run(T, T);
  db.prepare("INSERT INTO trip_stop_alert_state(trip_id, state, progress, updated_at) VALUES (1, '{}', '{}', ?)").run(T);
  stopOutbox(db, "stop:1:2:arrival");

  db.prepare("DELETE FROM trips WHERE id = 1").run();

  assert.equal(count(db, "trips"), 0);
  assert.equal(count(db, "trip_stop_alert_state"), 1);
});
