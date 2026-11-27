import type { DatabaseSync } from "node:sqlite";

/** Stop mail kinds; they mirror the CHECK constraint of `trip_stop_outbox`. */
export type StopAlertKind = "stop_arrival" | "stop_departure";

export interface NewStopOutbox {
  tripId: number;
  stopId: number;
  dedupeKey: string;
  kind: StopAlertKind;
  recipients: string[];
  subject: string;
  body: string;
  createdAt: string;
  nextAttemptAt: string;
}

/** Saved tracker state of a trip. `invalid` means the stored JSON is unreadable: the worker must skip the trip, never reset it. */
export interface StopStateRead {
  state: unknown;
  invalid: boolean;
}

export interface StopProgressRow {
  progress: unknown;
  updatedAt: string;
}

/** Stored in the `progress` column when the trip has no progress yet; `progressFor` skips such rows. */
const NO_PROGRESS = "null";

/**
 * Persistence for the trip stop alerts (tracker state, derived progress and the dedicated mail outbox), on the same
 * connection as the trips. The temperature `AlertStore` is intentionally untouched. No foreign key to trips: deleting a
 * trip must never fail because of stop alert rows.
 */
export class StopAlertStore {
  constructor(private readonly db: DatabaseSync) {}

  /** Runs `fn` in one write transaction; any throw rolls every write back. */
  tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // keep the original error
      }
      throw err;
    }
  }

  readState(tripId: number): StopStateRead {
    const r = this.db.prepare("SELECT state FROM trip_stop_alert_state WHERE trip_id = ?").get(tripId) as { state: string } | undefined;
    if (!r) return { state: null, invalid: false };
    try {
      return { state: JSON.parse(r.state), invalid: false };
    } catch {
      return { state: null, invalid: true };
    }
  }

  /**
   * Saves the tracker state and, when given, the derived progress. `progress === undefined` keeps the previous progress
   * (used while the worker is still catching up) and stores none when the trip had none.
   */
  upsert(tripId: number, state: unknown, progress: unknown | undefined, nowIso: string): void {
    const stateJson = JSON.stringify(state);
    if (progress === undefined) {
      this.db
        .prepare(
          `INSERT INTO trip_stop_alert_state(trip_id, state, progress, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT(trip_id) DO UPDATE SET state = excluded.state`,
        )
        .run(tripId, stateJson, NO_PROGRESS, nowIso);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO trip_stop_alert_state(trip_id, state, progress, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(trip_id) DO UPDATE SET state = excluded.state, progress = excluded.progress, updated_at = excluded.updated_at`,
      )
      .run(tripId, stateJson, JSON.stringify(progress), nowIso);
  }

  /** Derived progress per trip id; trips without state or without progress are absent from the map. */
  progressFor(tripIds: number[]): Map<number, StopProgressRow> {
    const out = new Map<number, StopProgressRow>();
    if (tripIds.length === 0) return out;
    const rows = this.db
      .prepare("SELECT trip_id, progress, updated_at FROM trip_stop_alert_state WHERE trip_id IN (SELECT value FROM json_each(?)) AND progress <> ?")
      .all(JSON.stringify(tripIds), NO_PROGRESS) as unknown as { trip_id: number; progress: string; updated_at: string }[];
    for (const r of rows) {
      try {
        out.set(r.trip_id, { progress: JSON.parse(r.progress), updatedAt: r.updated_at });
      } catch {
        // an unreadable progress column is reported as unavailable, never as an error
      }
    }
    return out;
  }

  /** Inserts a row; `false` when its `dedupeKey` already exists (nothing is written then). */
  enqueue(row: NewStopOutbox): boolean {
    const res = this.db
      .prepare(
        "INSERT OR IGNORE INTO trip_stop_outbox(trip_id, stop_id, dedupe_key, kind, recipients, subject, body, created_at, next_attempt_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(row.tripId, row.stopId, row.dedupeKey, row.kind, JSON.stringify(row.recipients), row.subject, row.body, row.createdAt, row.nextAttemptAt);
    return Number(res.changes) === 1;
  }

  /** Deletes state and pending mails of closed or deleted trips; returns their ids. Open trips are never touched. */
  discardOrphans(): number[] {
    const ids = (
      this.db
        .prepare(
          `SELECT trip_id FROM (
             SELECT trip_id FROM trip_stop_alert_state UNION SELECT trip_id FROM trip_stop_outbox
           ) x LEFT JOIN trips t ON t.id = x.trip_id
           WHERE t.id IS NULL OR t.closed_at IS NOT NULL ORDER BY x.trip_id`,
        )
        .all() as unknown as { trip_id: number }[]
    ).map((r) => r.trip_id);
    if (ids.length === 0) return ids;
    const json = JSON.stringify(ids);
    this.tx(() => {
      this.db.prepare("DELETE FROM trip_stop_alert_state WHERE trip_id IN (SELECT value FROM json_each(?))").run(json);
      this.db.prepare("DELETE FROM trip_stop_outbox WHERE trip_id IN (SELECT value FROM json_each(?))").run(json);
    });
    return ids;
  }
}
