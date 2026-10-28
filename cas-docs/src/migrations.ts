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
