import { test } from "node:test";
import { mkdtempSync, readdirSync, readlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { MIGRATIONS, migrate } from "../src/migrations";
import { OdometerStore } from "../src/store";

const NOW = "2026-03-10T03:05:00.000Z";

test("migrate creates the v1 schema and sets user_version", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  assert.equal((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, MIGRATIONS.length);
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((t) => t.name);
  for (const t of ["daily_km", "daily_runs", "trip_meters", "trips"]) assert.ok(tables.includes(t), t);
});

test("migrate is idempotent and keeps data", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.exec("INSERT INTO daily_runs(date, completed_at, devices) VALUES ('2026-03-09', 'x', 1)");
  migrate(db);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM daily_runs").get() as { n: number }).n, 1);
});

test("recordDay stores one row per device and marks the run", () => {
  const s = new OdometerStore(":memory:");
  s.recordDay("2026-03-09", [{ deviceId: 1, km: 12.5, source: "summary" }, { deviceId: 2, km: 0, source: "missing" }], NOW);
  assert.deepEqual(s.dailyRows("2026-03-09", "2026-03-09"), [
    { deviceId: 1, date: "2026-03-09", km: 12.5, source: "summary" },
    { deviceId: 2, date: "2026-03-09", km: 0, source: "missing" },
  ]);
  assert.deepEqual(s.completedDates("2026-03-01", "2026-03-31"), ["2026-03-09"]);
});

test("recordDay never overwrites an existing row (ON CONFLICT DO NOTHING)", () => {
  const s = new OdometerStore(":memory:");
  s.recordDay("2026-03-09", [{ deviceId: 1, km: 10, source: "summary" }], NOW);
  s.recordDay("2026-03-09", [{ deviceId: 1, km: 99, source: "summary" }], NOW);
  assert.equal(s.dailyRows("2026-03-09", "2026-03-09")[0]?.km, 10);
  assert.equal(s.dailyRows("2026-03-09", "2026-03-09").length, 1);
});

test("negative km is clamped to 0", () => {
  const s = new OdometerStore(":memory:");
  s.recordDay("2026-03-09", [{ deviceId: 1, km: -4.2, source: "summary" }], NOW);
  assert.equal(s.dailyRows("2026-03-09", "2026-03-09")[0]?.km, 0);
});

test("recordDay is atomic: a bad row leaves neither rows nor the run mark", () => {
  const s = new OdometerStore(":memory:");
  assert.throws(() =>
    s.recordDay("2026-03-09", [{ deviceId: 1, km: 1, source: "summary" }, { deviceId: 2, km: Number.NaN, source: "summary" }], NOW),
  );
  assert.deepEqual(s.dailyRows("2026-03-09", "2026-03-09"), []);
  assert.deepEqual(s.completedDates("2026-03-01", "2026-03-31"), []);
});

test("seedMeter inserts once and never overwrites; missingMeters lists the rest", () => {
  const s = new OdometerStore(":memory:");
  assert.deepEqual(s.missingMeters([1, 2]), [1, 2]);
  s.seedMeter(1, { km: 100, source: "device", positionId: 7 }, NOW);
  s.seedMeter(1, { km: 500, source: "gps", positionId: 8 }, "2026-04-01T00:00:00.000Z");
  s.seedMeter(2, null, NOW);
  assert.deepEqual(s.missingMeters([1, 2, 3]), [3]);
  assert.deepEqual(s.meter(1), { deviceId: 1, baselineKm: 100, baselineSource: "device", baselineAt: NOW, baselinePositionId: 7, baselinePositionAt: null });
  assert.deepEqual(s.meter(2), { deviceId: 2, baselineKm: null, baselineSource: null, baselineAt: NOW, baselinePositionId: null, baselinePositionAt: null });
});

const version = (db: DatabaseSync): number => (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;

test("a failing migration rolls back its own step and keeps earlier ones", () => {
  const db = new DatabaseSync(":memory:");
  const steps = ["CREATE TABLE a(x INTEGER);", "CREATE TABLE b(x INTEGER); THIS IS NOT SQL;"];
  assert.throws(() => migrate(db, steps));
  assert.equal(version(db), 1);
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((t) => t.name);
  assert.ok(tables.includes("a"));
  assert.ok(!tables.includes("b"));
  assert.throws(() => db.exec("COMMIT"), /no transaction/i); // nothing left open
});

test("a database from a newer version is refused", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`);
  assert.throws(() => migrate(db), /newer/i);
});

test("recordDay rejects empty entries, bad dates and non-integer device ids", () => {
  const s = new OdometerStore(":memory:");
  assert.throws(() => s.recordDay("2026-03-09", [], NOW), /empty/i);
  assert.throws(() => s.recordDay("2026-3-9", [{ deviceId: 1, km: 1, source: "summary" }], NOW), /Invalid date/);
  assert.throws(() => s.recordDay("2026-03-09", [{ deviceId: 1.5, km: 1, source: "summary" }], NOW), /deviceId/);
  assert.throws(() => s.recordDay("2026-03-09", [{ deviceId: Number.NaN, km: 1, source: "summary" }], NOW), /deviceId/);
  assert.deepEqual(s.completedDates("2026-01-01", "2026-12-31"), []);
});

test("recordDay reports how many negative values it clamped", () => {
  const s = new OdometerStore(":memory:");
  const r = s.recordDay("2026-03-09", [{ deviceId: 1, km: -1, source: "summary" }, { deviceId: 2, km: 3, source: "summary" }], NOW);
  assert.deepEqual(r, { clamped: 1 });
});

test("missingDevices lists devices without a row; late devices can be added to a completed day, rows stay immutable", () => {
  const s = new OdometerStore(":memory:");
  s.recordDay("2026-03-09", [{ deviceId: 1, km: 10, source: "summary" }], NOW);
  assert.deepEqual(s.missingDevices("2026-03-09", [1, 2, 3]), [2, 3]);
  s.recordDay("2026-03-09", [{ deviceId: 1, km: 99, source: "summary" }, { deviceId: 2, km: 4, source: "summary" }], "2026-03-10T03:00:00.000Z");
  assert.deepEqual(s.missingDevices("2026-03-09", [1, 2, 3]), [3]);
  assert.deepEqual(s.dailyRows("2026-03-09", "2026-03-09").map((r) => [r.deviceId, r.km]), [[1, 10], [2, 4]]);
  assert.deepEqual(s.completedDates("2026-03-01", "2026-03-31"), ["2026-03-09"]);
  assert.deepEqual(s.missingDevices("2026-03-08", [1]), [1]);
});

test("file database: WAL, busy_timeout, NORMAL sync, and data survives reopen", () => {
  const dir = mkdtempSync(join(tmpdir(), "odo-"));
  try {
    const path = join(dir, "o.db");
    const a = new OdometerStore(path);
    assert.equal(a.pragma("journal_mode"), "wal");
    assert.equal(a.pragma("busy_timeout"), 5000);
    assert.equal(a.pragma("synchronous"), 1); // NORMAL
    a.recordDay("2026-03-09", [{ deviceId: 1, km: 7, source: "summary" }], NOW);
    a.close();
    const b = new OdometerStore(path);
    assert.deepEqual(b.dailyRows("2026-03-09", "2026-03-09"), [{ deviceId: 1, date: "2026-03-09", km: 7, source: "summary" }]);
    assert.deepEqual(b.completedDates("2026-03-01", "2026-03-31"), ["2026-03-09"]);
    b.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a database error mid-day rolls everything back and surfaces the original error", () => {
  const s = new OdometerStore(":memory:");
  const bad = { deviceId: 2, km: 1, source: null } as unknown as { deviceId: number; km: number; source: string };
  assert.throws(() => s.recordDay("2026-03-09", [{ deviceId: 1, km: 1, source: "summary" }, bad], NOW), /NOT NULL/i);
  assert.deepEqual(s.dailyRows("2026-03-09", "2026-03-09"), []);
  assert.deepEqual(s.completedDates("2026-03-01", "2026-03-31"), []);
  s.recordDay("2026-03-09", [{ deviceId: 1, km: 1, source: "summary" }], NOW); // connection still usable
});

test("the handle is closed when migration fails in the constructor", () => {
  const dir = mkdtempSync(join(tmpdir(), "odo-"));
  try {
    const path = join(dir, "o.db");
    const db = new DatabaseSync(path);
    db.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`);
    db.close();
    const open = (): number => readdirSync("/proc/self/fd").filter((fd) => { try { return readlinkSync(`/proc/self/fd/${fd}`).startsWith(path); } catch { return false; } }).length;
    assert.equal(open(), 0);
    assert.throws(() => new OdometerStore(path), /newer/i);
    assert.equal(open(), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
