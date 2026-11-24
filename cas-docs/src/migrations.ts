import type { DatabaseSync } from "node:sqlite";

/** Ordered schema steps. Never edit a released step: append a new one. `PRAGMA user_version` is the applied count. */
export const MIGRATIONS: string[] = [
  `
  CREATE TABLE documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id INTEGER NOT NULL,
    type TEXT NOT NULL,
    expires_on TEXT,
    number TEXT,
    issuer TEXT,
    notes TEXT,
    file_id TEXT UNIQUE,
    file_name TEXT,
    file_mime TEXT,
    file_size INTEGER,
    file_uploaded_at TEXT,
    created_at TEXT NOT NULL,
    created_by INTEGER,
    updated_at TEXT,
    updated_by INTEGER,
    UNIQUE (device_id, type)
  );
  CREATE INDEX documents_expires ON documents(expires_on);
  `,
  // Step 2 (remitos / trips). Every statement is IF NOT EXISTS so a rollback via `PRAGMA user_version = 1` can re-apply it.
  // Deploy: take a `VACUUM INTO` backup first. Rollback: `PRAGMA user_version = 1` (new tables stay, ignored), safe only while
  // no remito files exist: the old build's startup sweep would quarantine them.
  `
  CREATE TABLE IF NOT EXISTS trips (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id INTEGER NOT NULL,
    started_at TEXT NOT NULL,
    closed_at TEXT,
    notes TEXT,
    verdict TEXT CHECK (verdict IS NULL OR verdict IN ('compliant', 'deviation', 'no_data', 'not_applicable', 'insufficient_coverage')),
    distance_m REAL,
    coverage REAL,
    snapshot TEXT,
    snapshot_version INTEGER,
    created_at TEXT NOT NULL,
    created_by INTEGER,
    closed_by INTEGER,
    updated_at TEXT,
    updated_by INTEGER
  );
  CREATE UNIQUE INDEX IF NOT EXISTS trips_one_open ON trips(device_id) WHERE closed_at IS NULL;
  CREATE INDEX IF NOT EXISTS trips_device_started ON trips(device_id, started_at);
  CREATE TABLE IF NOT EXISTS remitos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trip_id INTEGER NOT NULL REFERENCES trips(id),
    number TEXT NOT NULL,
    customer TEXT NOT NULL,
    destination TEXT,
    notes TEXT,
    created_at TEXT NOT NULL,
    created_by INTEGER,
    updated_at TEXT,
    updated_by INTEGER
  );
  CREATE INDEX IF NOT EXISTS remitos_trip ON remitos(trip_id);
  CREATE TABLE IF NOT EXISTS remito_lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    remito_id INTEGER NOT NULL REFERENCES remitos(id),
    position INTEGER NOT NULL,
    product TEXT NOT NULL,
    quantity REAL NOT NULL CHECK (quantity > 0),
    unit TEXT,
    lot TEXT,
    temp_min REAL,
    temp_max REAL,
    CHECK ((temp_min IS NULL) = (temp_max IS NULL)),
    CHECK (temp_min IS NULL OR temp_min <= temp_max)
  );
  CREATE INDEX IF NOT EXISTS remito_lines_remito ON remito_lines(remito_id);
  CREATE TABLE IF NOT EXISTS remito_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    remito_id INTEGER NOT NULL REFERENCES remitos(id),
    file_id TEXT NOT NULL UNIQUE,
    name TEXT,
    mime TEXT,
    size INTEGER,
    uploaded_at TEXT NOT NULL,
    uploaded_by INTEGER
  );
  CREATE INDEX IF NOT EXISTS remito_files_remito ON remito_files(remito_id);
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
