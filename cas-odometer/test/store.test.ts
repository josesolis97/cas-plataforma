import { test } from "node:test";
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
  assert.deepEqual(s.meter(1), { deviceId: 1, baselineKm: 100, baselineSource: "device", baselineAt: NOW, baselinePositionId: 7 });
  assert.deepEqual(s.meter(2), { deviceId: 2, baselineKm: null, baselineSource: null, baselineAt: NOW, baselinePositionId: null });
});
