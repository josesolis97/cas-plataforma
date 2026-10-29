import type { DatabaseSync } from "node:sqlite";

/** Ordered schema steps. Never edit a released step: append a new one. `PRAGMA user_version` is the applied count. */
export const MIGRATIONS: string[] = [
  `
  CREATE TABLE geofence_config (
    geofence_id INTEGER PRIMARY KEY,
    controlled INTEGER NOT NULL DEFAULT 0,
    threshold_min INTEGER NOT NULL CHECK (threshold_min BETWEEN 1 AND 1440),
    updated_by INTEGER,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE unit_sensor (
    device_id INTEGER PRIMARY KEY,
    attribute_key TEXT NOT NULL,
    trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('equals','rising')),
    trigger_value TEXT NOT NULL,
    updated_by INTEGER,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE waits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id INTEGER NOT NULL,
    geofence_id INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('open','closed')),
    mode TEXT NOT NULL CHECK (mode IN ('sensor','geofence')),
    started_at TEXT NOT NULL,
    sensor_at TEXT,
    ended_at TEXT,
    end_reason TEXT CHECK (end_reason IN ('exit','closed_by_config','device_removed')),
    threshold_min INTEGER NOT NULL CHECK (threshold_min BETWEEN 1 AND 1440),
    exceeded_at TEXT,
    exceeded_notified_at TEXT,
    sin_operacion INTEGER NOT NULL DEFAULT 0,
    merge_count INTEGER NOT NULL DEFAULT 0,
    low_confidence INTEGER NOT NULL DEFAULT 0,
    last_inside_at TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX waits_one_open ON waits(device_id, geofence_id) WHERE status = 'open';
  CREATE INDEX waits_status_device ON waits(status, device_id);
  CREATE INDEX waits_started ON waits(started_at);
  CREATE INDEX waits_pair_end ON waits(device_id, geofence_id, ended_at);
  CREATE TABLE device_cursor (
    device_id INTEGER PRIMARY KEY,
    position_id INTEGER NOT NULL,
    fix_time TEXT NOT NULL,
    sensor_value TEXT,
    inside TEXT NOT NULL DEFAULT '[]'
  );
  CREATE TABLE push_optin (
    user_id INTEGER PRIMARY KEY,
    enabled_at TEXT NOT NULL
  );
  CREATE TABLE meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  // Effects (exceeded) are written in the same transaction as the wait change and removed only once delivered.
  `
  CREATE TABLE outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    payload TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  `,
  // controlled_since moves only when a geofence becomes controlled; a threshold-only edit must not look like "controlled just now".
  `
  ALTER TABLE geofence_config ADD COLUMN controlled_since TEXT;
  -- Approximation: the last write of a controlled row is the closest instant we have to when it was switched on.
  UPDATE geofence_config SET controlled_since = updated_at WHERE controlled = 1;
  `,
  // A geofence that was never configured and is switched off has no threshold: it is stored as NULL, not invented.
  // SQLite cannot relax a NOT NULL in place, so the table is rebuilt. A controlled row must still carry 1..1440.
  `
  CREATE TABLE geofence_config_new (
    geofence_id INTEGER PRIMARY KEY,
    controlled INTEGER NOT NULL DEFAULT 0,
    threshold_min INTEGER CHECK (threshold_min IS NULL OR threshold_min BETWEEN 1 AND 1440),
    updated_by INTEGER,
    updated_at TEXT NOT NULL,
    controlled_since TEXT,
    CHECK (controlled = 0 OR threshold_min IS NOT NULL)
  );
  INSERT INTO geofence_config_new (geofence_id, controlled, threshold_min, updated_by, updated_at, controlled_since)
    SELECT geofence_id, controlled, threshold_min, updated_by, updated_at, controlled_since FROM geofence_config;
  DROP TABLE geofence_config;
  ALTER TABLE geofence_config_new RENAME TO geofence_config;
  `,
  // Retention scans closed waits by end time; the partial index keeps that cheap as history grows.
  `
  CREATE INDEX waits_closed_ended ON waits(ended_at) WHERE status = 'closed';
  `,
];

function userVersion(db: DatabaseSync): number {
  return (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
}

/**
 * Applies pending steps one transaction each. `BEGIN IMMEDIATE` takes the write lock first and the version is
 * re-read inside it, so two processes starting together cannot both apply the same step.
 */
export function migrate(db: DatabaseSync, migrations: string[] = MIGRATIONS): void {
  for (;;) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const v = userVersion(db);
      if (v > migrations.length) {
        throw new Error(`Database schema v${v} is newer than this build knows (v${migrations.length})`);
      }
      if (v === migrations.length) {
        db.exec("COMMIT");
        return;
      }
      db.exec(migrations[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // keep the original error
      }
      throw err;
    }
  }
}
