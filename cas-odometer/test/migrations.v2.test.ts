import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { MIGRATIONS, migrate } from "../src/migrations";

test("migration 2 keeps existing trips and meters, and lets km be null", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db, MIGRATIONS.slice(0, 1));
  db.exec("INSERT INTO trip_meters(device_id, baseline_km, baseline_source, baseline_at) VALUES (1, 5, 'gps', 'a')");
  db.exec(
    "INSERT INTO trips(device_id, started_at, ended_at, start_km, end_km, km, source, created_at) VALUES (1, 's', 'e', 1, 3, 2, 'gps', 'c')",
  );
  migrate(db);
  assert.equal((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, MIGRATIONS.length);
  assert.ok(MIGRATIONS.length >= 2);
  const t = db.prepare("SELECT id, km, clamped, ended_position_at FROM trips").get() as Record<string, unknown>;
  assert.deepEqual({ ...t }, { id: 1, km: 2, clamped: 0, ended_position_at: null });
  assert.equal((db.prepare("SELECT baseline_position_at AS p FROM trip_meters").get() as { p: null }).p, null);
  db.exec("INSERT INTO trips(device_id, started_at, ended_at, km, created_at) VALUES (1, 's', 'e', NULL, 'c')");
  // AUTOINCREMENT must continue after the rebuild instead of reusing ids.
  assert.equal((db.prepare("SELECT MAX(id) AS m FROM trips").get() as { m: number }).m, 2);
  const idx = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='trips_device_end'").get();
  assert.ok(idx);
});
