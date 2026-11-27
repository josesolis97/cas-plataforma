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

/** A pending stop mail as stored in `trip_stop_outbox`. */
export interface StopOutboxRow extends NewStopOutbox {
  id: number;
  attempts: number;
}

interface StopOutboxDbRow {
  id: number;
  trip_id: number;
  stop_id: number;
  dedupe_key: string;
  kind: string;
  recipients: string;
  subject: string;
  body: string;
  created_at: string;
  attempts: number;
  next_attempt_at: string;
}

const toStopOutbox = (r: StopOutboxDbRow): StopOutboxRow => ({
  id: r.id,
  tripId: r.trip_id,
  stopId: r.stop_id,
  dedupeKey: r.dedupe_key,
  kind: r.kind as StopAlertKind,
  recipients: JSON.parse(r.recipients) as string[],
  subject: r.subject,
  body: r.body,
  createdAt: r.created_at,
  attempts: r.attempts,
  nextAttemptAt: r.next_attempt_at,
});

export interface StopProgressRow {
  progress: unknown;
  updatedAt: string;
}

/** An open trip with at least one planned stop, as the worker's stop phase evaluates it. */
export interface StopTrip {
  id: number;
  deviceId: number;
  startedAt: string;
  /** Planned stops in order; `areaWkt` is the WKT exactly as stored. `remitos` are the ones linked to the stop (for the email). */
  stops: { id: number; position: number; name: string; areaWkt: string; remitos: { number: string; customer: string }[] }[];
}

/** Stored in the `progress` column when the trip has no progress yet; `progressFor` skips such rows. */
const NO_PROGRESS = "null";

/** Shape stored in the `progress` column: the progress plus the moment it was computed. */
function isEnvelope(v: unknown): v is { at: string; value: unknown } {
  return typeof v === "object" && v !== null && typeof (v as { at?: unknown }).at === "string" && "value" in v;
}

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
   * Saves the tracker state and, when given, the derived progress. `updated_at` is bumped on every write: it is the
   * worker's rotation key (`openTripsForStops`), so a trip that keeps catching up cannot starve the others. The progress
   * keeps its own timestamp inside the `progress` column, which only moves with progress writes. `progress === undefined`
   * keeps the previous progress (and its timestamp) and stores none when the trip had none.
   */
  upsert(tripId: number, state: unknown, progress: unknown | undefined, nowIso: string): void {
    const stateJson = JSON.stringify(state);
    if (progress === undefined) {
      this.db
        .prepare(
          `INSERT INTO trip_stop_alert_state(trip_id, state, progress, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT(trip_id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`,
        )
        .run(tripId, stateJson, NO_PROGRESS, nowIso);
      return;
    }
    const envelope = JSON.stringify({ at: nowIso, value: progress });
    this.db
      .prepare(
        `INSERT INTO trip_stop_alert_state(trip_id, state, progress, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(trip_id) DO UPDATE SET state = excluded.state, progress = excluded.progress, updated_at = excluded.updated_at`,
      )
      .run(tripId, stateJson, envelope, nowIso);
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
        const parsed: unknown = JSON.parse(r.progress);
        // rows without the envelope (written before it existed) fall back to the row timestamp
        if (isEnvelope(parsed)) out.set(r.trip_id, { progress: parsed.value, updatedAt: parsed.at });
        else out.set(r.trip_id, { progress: parsed, updatedAt: r.updated_at });
      } catch {
        // an unreadable progress column is reported as unavailable, never as an error
      }
    }
    return out;
  }

  /**
   * Open trips with at least one planned stop (cold lines are not needed). Trips never evaluated come first, then the
   * least recently updated, then by id, so a phase cut short by its budget resumes with the trips it has not reached.
   */
  openTripsForStops(): StopTrip[] {
    const trips = this.db
      .prepare(
        `SELECT t.id, t.device_id, t.started_at FROM trips t
         LEFT JOIN trip_stop_alert_state s ON s.trip_id = t.id
         WHERE t.closed_at IS NULL AND EXISTS (SELECT 1 FROM trip_stops p WHERE p.trip_id = t.id)
         ORDER BY (s.trip_id IS NULL) DESC, s.updated_at ASC, t.id ASC`,
      )
      .all() as unknown as { id: number; device_id: number; started_at: string }[];
    if (trips.length === 0) return [];
    const stops = this.db
      .prepare("SELECT id, trip_id, position, name, area FROM trip_stops WHERE trip_id IN (SELECT value FROM json_each(?)) ORDER BY trip_id, position, id")
      .all(JSON.stringify(trips.map((t) => t.id))) as unknown as { id: number; trip_id: number; position: number; name: string; area: string }[];
    const links = this.db
      .prepare(
        `SELECT rs.stop_id, r.number, r.customer FROM remito_stops rs JOIN remitos r ON r.id = rs.remito_id
         WHERE r.trip_id IN (SELECT value FROM json_each(?)) ORDER BY r.id`,
      )
      .all(JSON.stringify(trips.map((t) => t.id))) as unknown as { stop_id: number; number: string; customer: string }[];
    return trips.map((t) => ({
      id: t.id,
      deviceId: t.device_id,
      startedAt: t.started_at,
      stops: stops
        .filter((p) => p.trip_id === t.id)
        .map((p) => ({
          id: p.id,
          position: p.position,
          name: p.name,
          areaWkt: p.area,
          remitos: links.filter((l) => l.stop_id === p.id).map((l) => ({ number: l.number, customer: l.customer })),
        })),
    }));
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

  /** Mails whose retry time has come, oldest first. */
  dueOutbox(nowIso: string): StopOutboxRow[] {
    const rows = this.db.prepare("SELECT * FROM trip_stop_outbox WHERE next_attempt_at <= ? ORDER BY id").all(nowIso) as unknown as StopOutboxDbRow[];
    return rows.map(toStopOutbox);
  }

  outboxForTrip(tripId: number): StopOutboxRow[] {
    const rows = this.db.prepare("SELECT * FROM trip_stop_outbox WHERE trip_id = ? ORDER BY id").all(tripId) as unknown as StopOutboxDbRow[];
    return rows.map(toStopOutbox);
  }

  recordFailure(id: number, attempts: number, nextAttemptAt: string): void {
    this.db.prepare("UPDATE trip_stop_outbox SET attempts = ?, next_attempt_at = ? WHERE id = ?").run(attempts, nextAttemptAt, id);
  }

  deleteOutbox(id: number): void {
    this.db.prepare("DELETE FROM trip_stop_outbox WHERE id = ?").run(id);
  }

  /** Kill switch: deletes every pending stop mail so turning the switch back on never sends stale queued mail. Returns the count. */
  discardPendingOutbox(): number {
    return Number(this.db.prepare("DELETE FROM trip_stop_outbox").run().changes);
  }

  /** R13: deletes the pending mails of stops that are no longer in the plan of their trip; returns their trip and stop ids. */
  discardStaleOutbox(): { tripId: number; stopId: number }[] {
    const rows = this.db
      .prepare(
        `SELECT o.id, o.trip_id, o.stop_id FROM trip_stop_outbox o
         WHERE NOT EXISTS (SELECT 1 FROM trip_stops p WHERE p.id = o.stop_id AND p.trip_id = o.trip_id) ORDER BY o.id`,
      )
      .all() as unknown as { id: number; trip_id: number; stop_id: number }[];
    if (rows.length === 0) return [];
    this.tx(() => {
      for (const r of rows) this.db.prepare("DELETE FROM trip_stop_outbox WHERE id = ?").run(r.id);
    });
    return rows.map((r) => ({ tripId: r.trip_id, stopId: r.stop_id }));
  }

  isTripOpen(tripId: number): boolean {
    return this.db.prepare("SELECT 1 FROM trips WHERE id = ? AND closed_at IS NULL").get(tripId) !== undefined;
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
