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
  // Step 3 (trip stops). Every statement is IF NOT EXISTS so a rollback via `PRAGMA user_version = 2` can re-apply it.
  // Rollback: `PRAGMA user_version = 2` (the stop tables stay, ignored by the old build). Positions are dense and renumbered
  // by the store inside a transaction, hence no UNIQUE on them. The triggers are a backstop for the store's same-trip check.
  `
  CREATE TABLE IF NOT EXISTS trip_stops (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trip_id INTEGER NOT NULL REFERENCES trips(id),
    position INTEGER NOT NULL,
    geofence_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    area TEXT NOT NULL,
    shape TEXT CHECK (shape IS NULL OR shape IN ('circle', 'polygon')),
    added_at TEXT NOT NULL,
    added_by INTEGER,
    UNIQUE (trip_id, geofence_id)
  );
  CREATE INDEX IF NOT EXISTS trip_stops_trip ON trip_stops(trip_id, position);
  CREATE TABLE IF NOT EXISTS remito_stops (
    remito_id INTEGER PRIMARY KEY REFERENCES remitos(id),
    stop_id INTEGER NOT NULL REFERENCES trip_stops(id)
  );
  CREATE INDEX IF NOT EXISTS remito_stops_stop ON remito_stops(stop_id);
  CREATE TRIGGER IF NOT EXISTS remito_stops_same_trip_insert BEFORE INSERT ON remito_stops
  WHEN (SELECT trip_id FROM trip_stops WHERE id = NEW.stop_id) IS NOT (SELECT trip_id FROM remitos WHERE id = NEW.remito_id)
  BEGIN
    SELECT RAISE(ABORT, 'remito_stop_trip_mismatch');
  END;
  CREATE TRIGGER IF NOT EXISTS remito_stops_same_trip_update BEFORE UPDATE ON remito_stops
  WHEN (SELECT trip_id FROM trip_stops WHERE id = NEW.stop_id) IS NOT (SELECT trip_id FROM remitos WHERE id = NEW.remito_id)
  BEGIN
    SELECT RAISE(ABORT, 'remito_stop_trip_mismatch');
  END;
  CREATE TRIGGER IF NOT EXISTS remito_stops_stop_trip_immutable BEFORE UPDATE OF trip_id ON trip_stops
  WHEN OLD.trip_id IS NOT NEW.trip_id AND EXISTS (SELECT 1 FROM remito_stops WHERE stop_id = OLD.id)
  BEGIN
    SELECT RAISE(ABORT, 'remito_stop_trip_mismatch');
  END;
  `,
  // Step 4 (trip temperature alerts). Every statement is IF NOT EXISTS so a rollback via `PRAGMA user_version = 3` can re-apply it.
  // Rollback: `PRAGMA user_version = 3` (the alert tables stay, ignored by the old build). No FOREIGN KEY to trips on purpose:
  // foreign_keys is ON, so a reference would make deleting a trip with alert rows fail; trip ids are AUTOINCREMENT, never reused.
  `
  CREATE TABLE IF NOT EXISTS trip_alert_state (
    trip_id INTEGER PRIMARY KEY,
    state TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS trip_alert_outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trip_id INTEGER NOT NULL,
    episode_seq INTEGER NOT NULL,
    dedupe_key TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL CHECK (kind IN ('excursion', 'excursion_repeat', 'excursion_recovered', 'no_data', 'no_data_repeat', 'no_data_recovered')),
    recipients TEXT NOT NULL,
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS trip_alert_outbox_trip ON trip_alert_outbox(trip_id, id);
  `,
  // Step 5 (trip stop alerts). Every statement is IF NOT EXISTS so a rollback via `PRAGMA user_version = 4` can re-apply it.
  // Rollback: `PRAGMA user_version = 4` (the tables stay, ignored by the old build; queued stop mails are simply not sent).
  // Dedicated outbox: the temperature outbox and its cap counters stay untouched. No FOREIGN KEY to trips, same reason as step 4.
  `
  CREATE TABLE IF NOT EXISTS trip_stop_alert_state (
    trip_id INTEGER PRIMARY KEY,
    state TEXT NOT NULL,
    progress TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS trip_stop_outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trip_id INTEGER NOT NULL,
    stop_id INTEGER NOT NULL,
    dedupe_key TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL CHECK (kind IN ('stop_arrival', 'stop_departure')),
    recipients TEXT NOT NULL,
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS trip_stop_outbox_trip ON trip_stop_outbox(trip_id, id);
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
