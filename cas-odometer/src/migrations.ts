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
];

export function migrate(db: DatabaseSync): void {
  const current = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.exec("BEGIN");
    try {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
}
