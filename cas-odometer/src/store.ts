import { DatabaseSync } from "node:sqlite";
import { log } from "./log";
import { assertLocalDate } from "./localdate";
import { migrate } from "./migrations";
import type { TripDraft } from "./meter";

export interface DailyRow {
  deviceId: number;
  date: string;
  km: number;
  source: string;
}

/** Episodio de ralentí guardado (fechas ISO; `date` es el día local en que empezó) */
export interface IdleRow {
  deviceId: number;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  lat: number;
  lng: number;
  date: string;
}

export interface DayEntry {
  deviceId: number;
  km: number;
  source: string;
}

export interface Baseline {
  km: number;
  source: string;
  positionId: number | null;
  /** Fix time of the position the baseline came from. */
  positionAt?: string | null;
}

export interface Meter {
  deviceId: number;
  baselineKm: number | null;
  baselineSource: string | null;
  baselineAt: string;
  baselinePositionId: number | null;
  baselinePositionAt: string | null;
}

interface MeterRow {
  device_id: number;
  baseline_km: number | null;
  baseline_source: string | null;
  baseline_at: string;
  baseline_position_id: number | null;
  baseline_position_at: string | null;
}

export interface Trip extends TripDraft {
  id: number;
  deviceId: number;
  userId: number | null;
  userName: string | null;
  note: string | null;
  createdAt: string;
  updatedAt: string | null;
}

export interface ResetInput {
  deviceId: number;
  /** Compare-and-swap token: the `baselineAt` the caller saw. */
  expectedBaselineAt: string;
  draft: TripDraft;
  newBaseline: Baseline;
  at: string;
  user: { id: number; name: string };
  note: string | null;
}

interface TripRow {
  id: number;
  device_id: number;
  started_at: string;
  ended_at: string;
  start_km: number;
  end_km: number;
  km: number | null;
  source: string;
  source_mismatch: number;
  clamped: number;
  ended_position_at: string | null;
  user_id: number | null;
  user_name: string | null;
  note: string | null;
  created_at: string;
  updated_at: string | null;
}

const TRIP_COLUMNS =
  "id, device_id, started_at, ended_at, start_km, end_km, km, source, source_mismatch, clamped, ended_position_at, user_id, user_name, note, created_at, updated_at";

const toTrip = (r: TripRow): Trip => ({
  id: r.id,
  deviceId: r.device_id,
  startedAt: r.started_at,
  endedAt: r.ended_at,
  startKm: r.start_km,
  endKm: r.end_km,
  km: r.km,
  source: r.source,
  sourceMismatch: r.source_mismatch === 1,
  clamped: r.clamped === 1,
  endedPositionAt: r.ended_position_at,
  userId: r.user_id,
  userName: r.user_name,
  note: r.note,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

/** Ceiling of any `IN (...)` list; callers (the API) refuse larger scopes before getting here. */
export const MAX_IN_IDS = 500;

const placeholders = (n: number): string => {
  if (n > MAX_IN_IDS) throw new Error(`Refusing an IN list of ${n} ids (max ${MAX_IN_IDS})`);
  return placeholdersOf(n);
};
const placeholdersOf = (n: number): string => Array.from({ length: n }, () => "?").join(",");

const BUSY_TIMEOUT_MS = 5000;
const READABLE_PRAGMAS = new Set(["journal_mode", "busy_timeout", "synchronous"]);

export class OdometerStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    // busy_timeout first: switching to WAL itself needs a lock and must wait instead of failing instantly.
    this.db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA synchronous = NORMAL");
    log("info", "odometer.store.open", { journalMode: this.pragma("journal_mode") });
    try {
      migrate(this.db);
    } catch (err) {
      this.db.close();
      throw err;
    }
  }

  /** Reads back one of a few connection settings (diagnostics and tests). */
  pragma(name: string): string | number {
    if (!READABLE_PRAGMAS.has(name)) throw new Error(`Unsupported pragma: ${name}`);
    const row = this.db.prepare(`PRAGMA ${name}`).get() as Record<string, string | number>;
    return Object.values(row)[0]!;
  }

  close(): void {
    this.db.close();
  }

  /**
   * Stores rows of a local day and marks the day as run, atomically. Existing rows are immutable (snapshots are
   * never overwritten), so calling it again on a completed date only adds devices that have no row yet. Negative
   * deltas are clamped to 0 and counted in the result.
   */
  recordDay(date: string, entries: DayEntry[], at: string): { clamped: number } {
    assertLocalDate(date);
    if (entries.length === 0) throw new Error(`Refusing to record an empty day: ${date}`);
    for (const e of entries) {
      if (!Number.isInteger(e.deviceId)) throw new Error(`Invalid deviceId: ${String(e.deviceId)}`);
      if (!Number.isFinite(e.km)) throw new Error(`Invalid km for device ${e.deviceId} on ${date}`);
    }
    const insert = this.db.prepare(
      "INSERT INTO daily_km(device_id, date, km, source, captured_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(device_id, date) DO NOTHING",
    );
    let clamped = 0;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const e of entries) {
        if (e.km < 0) clamped++;
        insert.run(e.deviceId, date, Math.max(0, e.km), e.source, at);
      }
      this.db
        .prepare("INSERT INTO daily_runs(date, completed_at, devices) VALUES (?, ?, ?) ON CONFLICT(date) DO NOTHING")
        .run(date, at, entries.length);
      this.db.exec("COMMIT");
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // keep the original error
      }
      throw err;
    }
    if (clamped > 0) log("warn", "odometer.store.clamped_negative_km", { date, clamped });
    return { clamped };
  }

  /** Devices among `deviceIds` with no row on `date`; lets a scheduler top up a completed day with new devices. */
  missingDevices(date: string, deviceIds: number[]): number[] {
    const has = this.db.prepare("SELECT 1 FROM daily_km WHERE date = ? AND device_id = ?");
    return deviceIds.filter((id) => !has.get(date, id));
  }

  completedDates(from: string, to: string): string[] {
    const rows = this.db.prepare("SELECT date FROM daily_runs WHERE date BETWEEN ? AND ? ORDER BY date").all(from, to);
    return (rows as { date: string }[]).map((r) => r.date);
  }

  dailyRows(from: string, to: string): DailyRow[] {
    const rows = this.db
      .prepare("SELECT device_id, date, km, source FROM daily_km WHERE date BETWEEN ? AND ? ORDER BY date, device_id")
      .all(from, to) as { device_id: number; date: string; km: number; source: string }[];
    return rows.map((r) => ({ deviceId: r.device_id, date: r.date, km: r.km, source: r.source }));
  }

  /** Creates the shared meter of a device once. `null` baseline = the device has no position yet. */
  seedMeter(deviceId: number, baseline: Baseline | null, at: string): void {
    this.db
      .prepare(
        "INSERT OR IGNORE INTO trip_meters(device_id, baseline_km, baseline_source, baseline_at, baseline_position_id, baseline_position_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(deviceId, baseline?.km ?? null, baseline?.source ?? null, at, baseline?.positionId ?? null, baseline?.positionAt ?? null);
  }

  missingMeters(deviceIds: number[]): number[] {
    const has = this.db.prepare("SELECT 1 FROM trip_meters WHERE device_id = ?");
    return deviceIds.filter((id) => !has.get(id));
  }

  meter(deviceId: number): Meter | null {
    const r = this.db.prepare("SELECT device_id, baseline_km, baseline_source, baseline_at, baseline_position_id, baseline_position_at FROM trip_meters WHERE device_id = ?").get(deviceId) as MeterRow | undefined;
    if (!r) return null;
    return {
      deviceId: r.device_id,
      baselineKm: r.baseline_km,
      baselineSource: r.baseline_source,
      baselineAt: r.baseline_at,
      baselinePositionId: r.baseline_position_id,
      baselinePositionAt: r.baseline_position_at,
    };
  }

  /** Newest local date with a completed run, or null when none ran yet. */
  lastCompletedDate(): string | null {
    const r = this.db.prepare("SELECT MAX(date) AS d FROM daily_runs").get() as { d: string | null };
    return r.d;
  }

  dailyRowsFor(deviceIds: number[], from: string, to: string): DailyRow[] {
    if (deviceIds.length === 0) return [];
    const rows = this.db
      .prepare(
        `SELECT device_id, date, km, source FROM daily_km WHERE date BETWEEN ? AND ? AND device_id IN (${placeholders(deviceIds.length)}) ORDER BY date, device_id`,
      )
      .all(from, to, ...deviceIds) as { device_id: number; date: string; km: number; source: string }[];
    return rows.map((r) => ({ deviceId: r.device_id, date: r.date, km: r.km, source: r.source }));
  }

  /**
   * Gives a baseline to a meter that was seeded before its device had any position. Only ever fills once, and the
   * segment starts at `at` (the fill time). That is safe for the reset compare-and-swap: no reset can run while
   * `baseline_km` is null.
   */
  fillBaseline(deviceId: number, baseline: Baseline, at: string): boolean {
    const r = this.db
      .prepare(
        "UPDATE trip_meters SET baseline_km = ?, baseline_source = ?, baseline_position_id = ?, baseline_position_at = ?, baseline_at = ? WHERE device_id = ? AND baseline_km IS NULL",
      )
      .run(baseline.km, baseline.source, baseline.positionId, baseline.positionAt ?? null, at, deviceId);
    return Number(r.changes) === 1;
  }

  /**
   * Closes the open segment as a trip and opens the new baseline, in one write transaction. The meter row is moved
   * with `WHERE baseline_at = expected`: if another reset got there first it matches no row and nothing is written
   * (returns null), so concurrent resets cannot create duplicate trips.
   */
  resetMeter(input: ResetInput): { trip: Trip; meter: Meter } | null {
    const d = input.draft;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const moved = this.db
        .prepare(
          "UPDATE trip_meters SET baseline_km = ?, baseline_source = ?, baseline_at = ?, baseline_position_id = ?, baseline_position_at = ?, opened_by = ? WHERE device_id = ? AND baseline_at = ?",
        )
        .run(input.newBaseline.km, input.newBaseline.source, input.at, input.newBaseline.positionId, input.newBaseline.positionAt ?? null, input.user.id, input.deviceId, input.expectedBaselineAt);
      if (Number(moved.changes) !== 1) {
        this.db.exec("ROLLBACK");
        return null;
      }
      const ins = this.db
        .prepare(
          "INSERT INTO trips(device_id, started_at, ended_at, start_km, end_km, km, source, source_mismatch, clamped, ended_position_at, user_id, user_name, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(input.deviceId, d.startedAt, d.endedAt, d.startKm, d.endKm, d.km, d.source, d.sourceMismatch ? 1 : 0, d.clamped ? 1 : 0, d.endedPositionAt, input.user.id, input.user.name, input.note, input.at);
      this.db.exec("COMMIT");
      return { trip: this.trip(Number(ins.lastInsertRowid))!, meter: this.meter(input.deviceId)! };
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // keep the original error
      }
      throw err;
    }
  }

  /** A live (not soft-deleted) trip. */
  trip(id: number): Trip | null {
    const r = this.db.prepare(`SELECT ${TRIP_COLUMNS} FROM trips WHERE id = ? AND deleted_at IS NULL`).get(id) as TripRow | undefined;
    return r ? toTrip(r) : null;
  }

  /** Live trips of the devices that ended in `[fromIso, toIso)`, newest first. */
  trips(deviceIds: number[], fromIso: string, toIso: string): Trip[] {
    if (deviceIds.length === 0) return [];
    const rows = this.db
      .prepare(
        `SELECT ${TRIP_COLUMNS} FROM trips WHERE deleted_at IS NULL AND ended_at >= ? AND ended_at < ? AND device_id IN (${placeholders(deviceIds.length)}) ORDER BY ended_at DESC, id DESC`,
      )
      .all(fromIso, toIso, ...deviceIds) as unknown as TripRow[];
    return rows.map(toTrip);
  }

  setNote(id: number, note: string | null, at: string): Trip | null {
    const r = this.db.prepare("UPDATE trips SET note = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL").run(note, at, id);
    return Number(r.changes) === 1 ? this.trip(id) : null;
  }

  /** Soft delete: the row stays for audit, daily km is untouched. */
  softDelete(id: number, userId: number, at: string): boolean {
    const r = this.db.prepare("UPDATE trips SET deleted_at = ?, deleted_by = ? WHERE id = ? AND deleted_at IS NULL").run(at, userId, id);
    return Number(r.changes) === 1;
  }

  /**
   * Guarda los episodios de ralentí de un dispositivo en un día local y marca el día como procesado, en una sola
   * transacción. Reemplaza lo que hubiera de ese día (volver a procesarlo da el mismo resultado).
   */
  recordIdleDay(deviceId: number, date: string, episodes: { startedAt: string; endedAt: string; durationMs: number; lat: number; lng: number }[], at: string): void {
    assertLocalDate(date);
    if (!Number.isInteger(deviceId)) throw new Error(`Invalid deviceId: ${String(deviceId)}`);
    for (const e of episodes) {
      if (!Number.isFinite(e.durationMs) || e.durationMs < 0 || !Number.isFinite(e.lat) || !Number.isFinite(e.lng)) {
        throw new Error(`Invalid idle episode for device ${deviceId} on ${date}`);
      }
    }
    const insert = this.db.prepare(
      "INSERT INTO idle_episodes(device_id, started_at, ended_at, duration_ms, lat, lng, date) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(device_id, started_at) DO NOTHING",
    );
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("DELETE FROM idle_episodes WHERE device_id = ? AND date = ?").run(deviceId, date);
      for (const e of episodes) insert.run(deviceId, e.startedAt, e.endedAt, Math.round(e.durationMs), e.lat, e.lng, date);
      this.db
        .prepare("INSERT INTO idle_days(device_id, date, captured_at) VALUES (?, ?, ?) ON CONFLICT(device_id, date) DO UPDATE SET captured_at = excluded.captured_at")
        .run(deviceId, date, at);
      this.db.exec("COMMIT");
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // keep the original error
      }
      throw err;
    }
  }

  /** Días ya procesados de un dispositivo dentro de [from, to] */
  idleDoneDates(deviceId: number, from: string, to: string): Set<string> {
    const rows = this.db.prepare("SELECT date FROM idle_days WHERE device_id = ? AND date BETWEEN ? AND ?").all(deviceId, from, to) as { date: string }[];
    return new Set(rows.map((r) => r.date));
  }

  /** Cantidad de días procesados por dispositivo dentro de [from, to] */
  idleDoneCounts(deviceIds: number[], from: string, to: string): Map<number, number> {
    const out = new Map<number, number>();
    if (deviceIds.length === 0) return out;
    const rows = this.db
      .prepare(`SELECT device_id, COUNT(*) AS n FROM idle_days WHERE date BETWEEN ? AND ? AND device_id IN (${placeholders(deviceIds.length)}) GROUP BY device_id`)
      .all(from, to, ...deviceIds) as { device_id: number; n: number }[];
    for (const r of rows) out.set(r.device_id, Number(r.n));
    return out;
  }

  /** Episodios de ralentí de los dispositivos que empezaron en los días locales [from, to], del más viejo al más nuevo */
  idleRows(deviceIds: number[], from: string, to: string): IdleRow[] {
    if (deviceIds.length === 0) return [];
    const rows = this.db
      .prepare(
        `SELECT device_id, started_at, ended_at, duration_ms, lat, lng, date FROM idle_episodes WHERE date BETWEEN ? AND ? AND device_id IN (${placeholders(deviceIds.length)}) ORDER BY started_at, device_id`,
      )
      .all(from, to, ...deviceIds) as { device_id: number; started_at: string; ended_at: string; duration_ms: number; lat: number; lng: number; date: string }[];
    return rows.map((r) => ({ deviceId: r.device_id, startedAt: r.started_at, endedAt: r.ended_at, durationMs: Number(r.duration_ms), lat: r.lat, lng: r.lng, date: r.date }));
  }
}
