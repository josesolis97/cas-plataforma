import type { DatabaseSync } from "node:sqlite";

/** Ordered schema steps. Never edit a released step: append a new one. `PRAGMA user_version` is the applied count. */
export const MIGRATIONS: string[] = [
  `
  CREATE TABLE daily_km (
    device_id INTEGER NOT NULL,
    date TEXT NOT NULL,
    km REAL NOT NULL,
    source TEXT NOT NULL DEFAULT 'summary',
    captured_at TEXT,
    PRIMARY KEY (device_id, date)
  ) WITHOUT ROWID;
  CREATE INDEX daily_km_date ON daily_km(date);

  CREATE TABLE daily_runs (
    date TEXT PRIMARY KEY,
    completed_at TEXT,
    devices INTEGER
  );

  CREATE TABLE trip_meters (
    device_id INTEGER PRIMARY KEY,
    baseline_km REAL,
    baseline_source TEXT,
    baseline_at TEXT NOT NULL,
    baseline_position_id INTEGER,
    opened_by INTEGER
  );

  CREATE TABLE trips (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id INTEGER NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL,
    start_km REAL,
    end_km REAL,
    km REAL NOT NULL,
    source TEXT,
    source_mismatch INTEGER NOT NULL DEFAULT 0,
    user_id INTEGER,
    user_name TEXT,
    note TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT,
    deleted_at TEXT,
    deleted_by INTEGER
  );
  CREATE INDEX trips_device_end ON trips(device_id, ended_at) WHERE deleted_at IS NULL;
  `,
  // v2: trips.km becomes nullable (a source change leaves no trustworthy number), plus the clamped flag and the fix
  // time of the closing position; trip_meters remembers the fix time of its baseline. SQLite cannot drop NOT NULL, so
  // trips is rebuilt (all rows and ids are preserved).
  `
  ALTER TABLE trip_meters ADD COLUMN baseline_position_at TEXT;

  CREATE TABLE trips_v2 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id INTEGER NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL,
    start_km REAL,
    end_km REAL,
    km REAL,
    source TEXT,
    source_mismatch INTEGER NOT NULL DEFAULT 0,
    user_id INTEGER,
    user_name TEXT,
    note TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT,
    deleted_at TEXT,
    deleted_by INTEGER,
    clamped INTEGER NOT NULL DEFAULT 0,
    ended_position_at TEXT
  );
  INSERT INTO trips_v2(id, device_id, started_at, ended_at, start_km, end_km, km, source, source_mismatch, user_id, user_name, note, created_at, updated_at, deleted_at, deleted_by)
    SELECT id, device_id, started_at, ended_at, start_km, end_km, km, source, source_mismatch, user_id, user_name, note, created_at, updated_at, deleted_at, deleted_by FROM trips;
  DROP TABLE trips;
  ALTER TABLE trips_v2 RENAME TO trips;
  CREATE INDEX trips_device_end ON trips(device_id, ended_at) WHERE deleted_at IS NULL;
  `,
  // v3: ralentí (motor encendido sin moverse) por dispositivo y día local. idle_days marca un día ya procesado,
  // tenga o no episodios, para no volver a pedir sus posiciones.
  `
  CREATE TABLE idle_episodes (
    device_id INTEGER NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL,
    duration_ms INTEGER NOT NULL,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    date TEXT NOT NULL,
    PRIMARY KEY (device_id, started_at)
  ) WITHOUT ROWID;
  CREATE INDEX idle_episodes_date ON idle_episodes(date, device_id);

  CREATE TABLE idle_days (
    device_id INTEGER NOT NULL,
    date TEXT NOT NULL,
    captured_at TEXT NOT NULL,
    PRIMARY KEY (device_id, date)
  ) WITHOUT ROWID;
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
