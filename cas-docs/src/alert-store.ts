import type { DatabaseSync } from "node:sqlite";

/** Alert mail kinds; they mirror the CHECK constraint of `trip_alert_outbox`. */
export type AlertKind = "excursion" | "excursion_repeat" | "excursion_recovered" | "no_data" | "no_data_repeat" | "no_data_recovered";

/** A remito line with a required range (both bounds set). */
export interface AlertLine {
  remitoId: number;
  remitoNumber: string;
  product: string;
  lot: string | null;
  tempMin: number;
  tempMax: number;
}

/** What the worker evaluates for one trip: its cold-chain lines, all its remitos and the saved machine state. */
export interface AlertTrip {
  id: number;
  deviceId: number;
  startedAt: string;
  notes: string | null;
  remitos: { id: number; number: string; customer: string }[];
  /** Empty when the trip was edited to no cold-chain line but still has a state row. */
  coldLines: AlertLine[];
  /** Parsed state JSON, `null` when none was saved yet (or when it is unreadable, see `stateInvalid`). The pure machine owns its shape. */
  state: unknown;
  /** The saved state is not valid JSON: the worker must skip the trip instead of treating it as fresh (that would reset the cap). */
  stateInvalid: boolean;
}

export interface NewOutbox {
  tripId: number;
  episodeSeq: number;
  dedupeKey: string;
  kind: AlertKind;
  recipients: string[];
  subject: string;
  body: string;
  createdAt: string;
  nextAttemptAt: string;
}

export interface OutboxRow extends NewOutbox {
  id: number;
  attempts: number;
}

interface TripRow {
  id: number;
  device_id: number;
  started_at: string;
  notes: string | null;
  state: string | null;
}

interface LineRow {
  trip_id: number;
  remito_id: number;
  number: string;
  product: string;
  lot: string | null;
  temp_min: number | null;
  temp_max: number | null;
}

interface RemitoRow {
  id: number;
  trip_id: number;
  number: string;
  customer: string;
}

interface OutboxDbRow {
  id: number;
  trip_id: number;
  episode_seq: number;
  dedupe_key: string;
  kind: string;
  recipients: string;
  subject: string;
  body: string;
  created_at: string;
  attempts: number;
  next_attempt_at: string;
}

const toOutbox = (r: OutboxDbRow): OutboxRow => ({
  id: r.id,
  tripId: r.trip_id,
  episodeSeq: r.episode_seq,
  dedupeKey: r.dedupe_key,
  kind: r.kind as AlertKind,
  recipients: JSON.parse(r.recipients) as string[],
  subject: r.subject,
  body: r.body,
  createdAt: r.created_at,
  attempts: r.attempts,
  nextAttemptAt: r.next_attempt_at,
});

function parseJson(raw: string | null): { ok: true; value: unknown } | { ok: false } {
  if (raw === null) return { ok: true, value: null };
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false };
  }
}

const COLD = "l.temp_min IS NOT NULL AND l.temp_max IS NOT NULL";

/**
 * Persistence for the temperature alert worker (state per trip and mail outbox), on the same connection as the trips.
 * No foreign key to trips: `foreign_keys` is ON and deleting a trip must never fail because of alert rows.
 */
export class AlertStore {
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

  /** Open trips with at least one cold-chain line, or that already have a state row (so an edit away from cold chain is seen). */
  openTripsForAlerts(): AlertTrip[] {
    const trips = this.db
      .prepare(
        `SELECT t.id, t.device_id, t.started_at, t.notes, s.state FROM trips t
         LEFT JOIN trip_alert_state s ON s.trip_id = t.id
         WHERE t.closed_at IS NULL
           AND (s.trip_id IS NOT NULL OR EXISTS (
             SELECT 1 FROM remitos r JOIN remito_lines l ON l.remito_id = r.id WHERE r.trip_id = t.id AND ${COLD}))
         ORDER BY t.id`,
      )
      .all() as unknown as TripRow[];
    if (trips.length === 0) return [];
    const ids = JSON.stringify(trips.map((t) => t.id));
    const remitos = this.db
      .prepare("SELECT id, trip_id, number, customer FROM remitos WHERE trip_id IN (SELECT value FROM json_each(?)) ORDER BY id")
      .all(ids) as unknown as RemitoRow[];
    const lines = this.db
      .prepare(
        `SELECT r.trip_id, r.id AS remito_id, r.number, l.product, l.lot, l.temp_min, l.temp_max
         FROM remitos r JOIN remito_lines l ON l.remito_id = r.id
         WHERE r.trip_id IN (SELECT value FROM json_each(?)) AND ${COLD}
         ORDER BY r.id, l.position, l.id`,
      )
      .all(ids) as unknown as LineRow[];
    return trips.map((t) => {
      const parsed = parseJson(t.state);
      return {
        id: t.id,
        deviceId: t.device_id,
        startedAt: t.started_at,
        notes: t.notes,
        remitos: remitos.filter((r) => r.trip_id === t.id).map((r) => ({ id: r.id, number: r.number, customer: r.customer })),
        coldLines: lines
          .filter((l) => l.trip_id === t.id)
          .map((l) => ({ remitoId: l.remito_id, remitoNumber: l.number, product: l.product, lot: l.lot, tempMin: l.temp_min!, tempMax: l.temp_max! })),
        state: parsed.ok ? parsed.value : null,
        stateInvalid: !parsed.ok,
      };
    });
  }

  /** Trips that have a state row but are closed or deleted: the worker discards them silently. */
  orphanStateTripIds(): number[] {
    const rows = this.db
      .prepare("SELECT s.trip_id FROM trip_alert_state s LEFT JOIN trips t ON t.id = s.trip_id WHERE t.id IS NULL OR t.closed_at IS NOT NULL ORDER BY s.trip_id")
      .all() as unknown as { trip_id: number }[];
    return rows.map((r) => r.trip_id);
  }

  isTripOpen(tripId: number): boolean {
    return this.db.prepare("SELECT 1 FROM trips WHERE id = ? AND closed_at IS NULL").get(tripId) !== undefined;
  }

  getState(tripId: number): unknown {
    const r = this.db.prepare("SELECT state FROM trip_alert_state WHERE trip_id = ?").get(tripId) as { state: string } | undefined;
    return r ? JSON.parse(r.state) : null;
  }

  upsertState(tripId: number, state: unknown, nowIso: string): void {
    this.db
      .prepare("INSERT INTO trip_alert_state(trip_id, state, updated_at) VALUES (?, ?, ?) ON CONFLICT(trip_id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at")
      .run(tripId, JSON.stringify(state), nowIso);
  }

  deleteState(tripId: number): void {
    this.db.prepare("DELETE FROM trip_alert_state WHERE trip_id = ?").run(tripId);
  }

  /** Inserts a row; `false` when its `dedupeKey` already exists (nothing is written then). */
  enqueue(row: NewOutbox): boolean {
    const res = this.db
      .prepare(
        "INSERT OR IGNORE INTO trip_alert_outbox(trip_id, episode_seq, dedupe_key, kind, recipients, subject, body, created_at, next_attempt_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(row.tripId, row.episodeSeq, row.dedupeKey, row.kind, JSON.stringify(row.recipients), row.subject, row.body, row.createdAt, row.nextAttemptAt);
    return Number(res.changes) === 1;
  }

  /** Rows ready to send, ascending id: a recovery can never overtake the alert it follows. */
  dueOutbox(nowIso: string): OutboxRow[] {
    const rows = this.db.prepare("SELECT * FROM trip_alert_outbox WHERE next_attempt_at <= ? ORDER BY id").all(nowIso) as unknown as OutboxDbRow[];
    return rows.map(toOutbox);
  }

  outboxForTrip(tripId: number): OutboxRow[] {
    const rows = this.db.prepare("SELECT * FROM trip_alert_outbox WHERE trip_id = ? ORDER BY id").all(tripId) as unknown as OutboxDbRow[];
    return rows.map(toOutbox);
  }

  recordFailure(id: number, attempts: number, nextAttemptAt: string): void {
    this.db.prepare("UPDATE trip_alert_outbox SET attempts = ?, next_attempt_at = ? WHERE id = ?").run(attempts, nextAttemptAt, id);
  }

  deleteOutbox(id: number): void {
    this.db.prepare("DELETE FROM trip_alert_outbox WHERE id = ?").run(id);
  }

  deleteTripOutbox(tripId: number): void {
    this.db.prepare("DELETE FROM trip_alert_outbox WHERE trip_id = ?").run(tripId);
  }

  deleteEpisodeOutbox(tripId: number, episodeSeq: number): void {
    this.db.prepare("DELETE FROM trip_alert_outbox WHERE trip_id = ? AND episode_seq = ?").run(tripId, episodeSeq);
  }
}
