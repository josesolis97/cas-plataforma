import { DatabaseSync } from "node:sqlite";
import { log } from "./log";
import { assertLocalDate } from "./localdate";
import { migrate } from "./migrations";

export interface DailyRow {
  deviceId: number;
  date: string;
  km: number;
  source: string;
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
}

export interface Meter {
  deviceId: number;
  baselineKm: number | null;
  baselineSource: string | null;
  baselineAt: string;
  baselinePositionId: number | null;
}

interface MeterRow {
  device_id: number;
  baseline_km: number | null;
  baseline_source: string | null;
  baseline_at: string;
  baseline_position_id: number | null;
}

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
        "INSERT OR IGNORE INTO trip_meters(device_id, baseline_km, baseline_source, baseline_at, baseline_position_id) VALUES (?, ?, ?, ?, ?)",
      )
      .run(deviceId, baseline?.km ?? null, baseline?.source ?? null, at, baseline?.positionId ?? null);
  }

  missingMeters(deviceIds: number[]): number[] {
    const has = this.db.prepare("SELECT 1 FROM trip_meters WHERE device_id = ?");
    return deviceIds.filter((id) => !has.get(id));
  }

  meter(deviceId: number): Meter | null {
    const r = this.db.prepare("SELECT device_id, baseline_km, baseline_source, baseline_at, baseline_position_id FROM trip_meters WHERE device_id = ?").get(deviceId) as MeterRow | undefined;
    if (!r) return null;
    return {
      deviceId: r.device_id,
      baselineKm: r.baseline_km,
      baselineSource: r.baseline_source,
      baselineAt: r.baseline_at,
      baselinePositionId: r.baseline_position_id,
    };
  }
}
