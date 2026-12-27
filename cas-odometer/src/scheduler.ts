import { addDays, dateRange, dayRange, localDate, nextLocalMidnight } from "./localdate";
import { detectIdle, idleDevices } from "./idle";
import type { LogFn } from "./log";
import type { OdometerStore } from "./store";
import { abortableSleep } from "./sleep";
import { TraccarError, type TraccarReader } from "./traccar";

/** Waits before retrying after a transient failure; once exhausted the next nightly run is the retry. */
export const RETRY_DELAYS_MS = [1 * 60_000, 5 * 60_000, 15 * 60_000] as const;
/** The nightly run starts a few minutes after midnight so Traccar has closed the previous day. */
const NIGHTLY_OFFSET_MS = 5 * 60_000;
/** Pause between two dates (and two meter seeds) so a 90-day first launch does not hammer Traccar. */
const DEFAULT_THROTTLE_MS = 250;
/** After the short retries are exhausted, keep trying this often until the nightly run. */
const LONG_OUTAGE_RETRY_MS = 60 * 60_000;
/**
 * Only dates this recent are retried when Traccar returns nothing for every device (it may simply not be ready).
 * Older all-missing dates genuinely have no data (before the devices existed, or beyond Traccar's retention) and are
 * recorded as such; otherwise the oldest-first backfill would be stuck on them forever.
 */
const RECENT_WINDOW_DAYS = 2;
/** Días hacia atrás que se calculan de ralentí cuando un dispositivo entra en un grupo con el control activado */
export const DEFAULT_IDLE_BACKFILL_DAYS = 30;

export interface SchedulerStatus {
  enabled: boolean;
  reason?: string;
  running: boolean;
  /** ISO time of the last run that finished with no failed dates. */
  lastSuccessAt: string | null;
  /** Kind of the last failed run (`transient|auth|protocol|unexpected`), cleared by the next success. */
  lastErrorKind: string | null;
  lastErrorAt: string | null;
  /** ISO time of the next armed run, null when none is armed. */
  nextRunAt: string | null;
  /** Failed runs since the last success. */
  consecutiveFailures: number;
  /** Dates the last run could not record because of a non-retryable error. */
  failedDates: string[];
  /** Última pasada de ralentí: días procesados, o el tipo de error si falló (no afecta al resto del estado) */
  idle?: { lastRunAt: string; daysRecorded: number; devices: number; errorKind: string | null } | null;
}

export interface Scheduler {
  /** Starts the catch-up run (not awaited) and the nightly timer. */
  start(): void;
  /** Runs now unless a run is already in flight, in which case it joins that one. Never rejects. */
  runOnce(): Promise<void>;
  /** Resolves when no run is in flight. */
  idle(): Promise<void>;
  stop(): void;
  status(): SchedulerStatus;
}

export interface SchedulerDeps {
  reader: TraccarReader;
  store: OdometerStore;
  tz: string;
  backfillDays: number;
  log: LogFn;
  now?: () => Date;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** Pause used between dates and between meter seeds. The default wakes up early on shutdown. */
  sleep?: (ms: number) => Promise<void>;
  /** Length of that pause. Default 250 ms. */
  throttleMs?: number;
  /** Shutdown signal; once aborted no new work starts. */
  signal?: AbortSignal;
  /** Días de ralentí hacia atrás por dispositivo. Default 30 */
  idleBackfillDays?: number;
}

interface SeedResult {
  /** First `auth` failure; seeding stops there because every further call would fail the same way. */
  authError: TraccarError | null;
}

interface CatchUpResult {
  recorded: number;
  missing: number;
  clamped: number;
  failed: { date: string; kind: string }[];
}

export function createScheduler(deps: SchedulerDeps): Scheduler {
  const { reader, store, tz, log } = deps;
  const now = deps.now ?? (() => new Date());
  const setTimer =
    deps.setTimer ??
    ((fn, ms) => {
      const t = setTimeout(fn, ms);
      t.unref();
      return t;
    });
  const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as NodeJS.Timeout));
  const sleep = deps.sleep ?? ((ms) => abortableSleep(ms, deps.signal));
  const throttleMs = deps.throttleMs ?? DEFAULT_THROTTLE_MS;

  let current: Promise<void> | null = null;
  let timer: unknown = null;
  let nextRunAt: Date | null = null;
  let stopped = false;
  let retryCount = 0;
  let consecutiveFailures = 0;
  let lastSuccessAt: string | null = null;
  let lastErrorKind: string | null = null;
  let lastErrorAt: string | null = null;
  let failedDates: string[] = [];
  let idleStatus: SchedulerStatus["idle"] = null;
  const idleBackfillDays = deps.idleBackfillDays ?? DEFAULT_IDLE_BACKFILL_DAYS;

  const disarm = (): void => {
    if (timer !== null) clearTimer(timer);
    timer = null;
    nextRunAt = null;
  };
  const arm = (ms: number): void => {
    disarm();
    if (stopped) return;
    nextRunAt = new Date(now().getTime() + ms);
    timer = setTimer(() => void runOnce(), ms);
  };
  const nightlyAt = (): number => nextLocalMidnight(now(), tz).getTime() + NIGHTLY_OFFSET_MS;
  const armNightly = (): void => {
    retryCount = 0;
    arm(nightlyAt() - now().getTime());
  };

  const throwIfAborted = (): void => {
    if (deps.signal?.aborted || stopped) throw new TraccarError("aborted", "scheduler stopped", "");
  };
  const pause = async (): Promise<void> => {
    await sleep(throttleMs);
    throwIfAborted();
  };

  /** Seeds the shared trip meter of devices that have none. No trip is created; a device without position is skipped. */
  async function seedMeters(ids: number[]): Promise<SeedResult> {
    let first = true;
    for (const id of store.missingMeters(ids)) {
      throwIfAborted();
      if (!first) await pause();
      first = false;
      try {
        const pos = await reader.latestPosition(id);
        if (pos) store.seedMeter(id, { km: pos.km, source: pos.source, positionId: pos.positionId, positionAt: pos.positionAt }, now().toISOString());
      } catch (error) {
        // One device must not block the others (or the daily km that is already stored); the next run retries it.
        if (error instanceof TraccarError && error.kind === "aborted") throw error;
        if (error instanceof TraccarError && error.kind === "auth") {
          log("error", "odometer.seed.failed", { deviceId: id, error });
          return { authError: error };
        }
        log("warn", "odometer.seed.failed", { deviceId: id, error });
      }
    }
    return { authError: null };
  }

  /**
   * Fills every date in [today - backfill, yesterday]; completed dates are only topped up for new devices.
   * transient/auth errors stop the run; any other error is isolated to its date and reported at the end.
   */
  async function catchUp(ids: number[]): Promise<CatchUpResult> {
    const today = localDate(now(), tz);
    const from = addDays(today, -deps.backfillDays);
    const to = addDays(today, -1);
    const recentFrom = addDays(today, -RECENT_WINDOW_DAYS);
    const completed = new Set(store.completedDates(from, to));
    const out: CatchUpResult = { recorded: 0, missing: 0, clamped: 0, failed: [] };
    let fetched = false;
    for (const date of dateRange(from, to)) {
      const topUp = completed.has(date);
      const wanted = topUp ? store.missingDevices(date, ids) : ids;
      if (wanted.length === 0) continue;
      throwIfAborted();
      if (fetched) await pause();
      fetched = true;
      try {
        const range = dayRange(date, tz);
        // summaryFor throws if any chunk fails, so a day is only recorded (and marked complete) when all chunks arrived.
        const rows = [...(await reader.summaryFor(wanted, range.from, range.to))];
        throwIfAborted();
        const missing = rows.filter(([, r]) => r.source === "missing").length;
        // Nothing at all for a whole fleet on a recent date means Traccar was not ready, not that nobody moved.
        // A top-up is exempt: a device added later keeps a permanent "missing" row for the older dates, by design.
        if (!topUp && missing === rows.length) {
          if (date >= recentFrom) {
            throw new TraccarError("transient", `Traccar returned no data for any device on ${date}`, "/api/reports/summary");
          }
          log("info", "odometer.run.empty_day", { date, devices: rows.length });
        }
        const { clamped } = store.recordDay(date, rows.map(([deviceId, r]) => ({ deviceId, km: r.km, source: r.source })), now().toISOString());
        out.recorded++;
        out.missing += missing;
        out.clamped += clamped;
      } catch (error) {
        if (error instanceof TraccarError && (error.kind === "aborted" || error.kind === "transient" || error.kind === "auth")) throw error;
        const kind = error instanceof TraccarError ? error.kind : "unexpected";
        out.failed.push({ date, kind });
        log("error", "odometer.run.date_failed", { date, kind, error });
      }
    }
    return out;
  }

  /**
   * Ralentí de los dispositivos de grupos con el control activado: cada día cerrado de los últimos
   * `idleBackfillDays` que falte se calcula con las posiciones del día. Un dispositivo sin acceso o con un error de
   * protocolo se salta (se reintenta en la próxima pasada); transient/auth cortan la fase. Nunca afecta a los km.
   */
  async function idlePhase(): Promise<void> {
    const startedAt = now().getTime();
    let recorded = 0;
    let devices = 0;
    try {
      const [list, groups] = await Promise.all([reader.devicesWithGroup(), reader.groups()]);
      const ids = idleDevices(list, groups);
      devices = ids.length;
      const today = localDate(now(), tz);
      const from = addDays(today, -idleBackfillDays);
      const to = addDays(today, -1);
      for (const id of ids) {
        const done = store.idleDoneDates(id, from, to);
        for (const date of dateRange(from, to)) {
          if (done.has(date)) continue;
          throwIfAborted();
          await pause();
          const range = dayRange(date, tz);
          let points;
          try {
            points = await reader.route(id, range.from, range.to);
          } catch (error) {
            if (error instanceof TraccarError && (error.kind === "access_denied" || error.kind === "protocol")) {
              log("warn", "odometer.idle.device_skipped", { deviceId: id, date, kind: error.kind });
              break;
            }
            throw error;
          }
          const episodes = detectIdle(points).map((e) => ({
            startedAt: new Date(e.startMs).toISOString(),
            endedAt: new Date(e.endMs).toISOString(),
            durationMs: e.endMs - e.startMs,
            lat: e.lat,
            lng: e.lng,
          }));
          store.recordIdleDay(id, date, episodes, now().toISOString());
          recorded++;
        }
      }
      log("info", "odometer.idle.done", { devices, daysRecorded: recorded, durationMs: now().getTime() - startedAt });
      idleStatus = { lastRunAt: now().toISOString(), daysRecorded: recorded, devices, errorKind: null };
    } catch (error) {
      if (error instanceof TraccarError && error.kind === "aborted") throw error;
      const kind = error instanceof TraccarError ? error.kind : "unexpected";
      log(kind === "transient" ? "warn" : "error", "odometer.idle.failed", { kind, daysRecorded: recorded, error });
      idleStatus = { lastRunAt: now().toISOString(), daysRecorded: recorded, devices, errorKind: kind };
    }
  }

  async function execute(): Promise<void> {
    disarm();
    if (stopped) return;
    failedDates = [];
    const startedAt = now().getTime();
    try {
      throwIfAborted();
      log("info", "odometer.run.start", { backfillDays: deps.backfillDays });
      const ids = await reader.listDevices();
      // An empty list would "complete" every day with nothing; treat it as a failed read instead.
      if (ids.length === 0) throw new TraccarError("transient", "Traccar returned no devices", "/api/devices");
      // Daily km first: it is the irreplaceable data. Meters can always be seeded later.
      const res = await catchUp(ids);
      const seeded = await seedMeters(ids);
      // Ralentí al final: es lo más pesado (posiciones de un día entero por dispositivo) y lo menos urgente
      await idlePhase();
      failedDates = res.failed.map((f) => f.date);
      log("info", "odometer.run.done", {
        devices: ids.length,
        daysRecorded: res.recorded,
        missingCount: res.missing,
        clamped: res.clamped,
        failedDates,
        durationMs: now().getTime() - startedAt,
      });
      if (res.failed.length > 0 || seeded.authError) {
        lastErrorKind = seeded.authError ? "auth" : res.failed.at(-1)!.kind;
        lastErrorAt = now().toISOString();
        consecutiveFailures++;
      } else {
        lastSuccessAt = now().toISOString();
        lastErrorKind = null;
        consecutiveFailures = 0;
      }
      armNightly();
    } catch (err) {
      if (err instanceof TraccarError && err.kind === "aborted") return;
      const kind = err instanceof TraccarError ? err.kind : "unexpected";
      lastErrorKind = kind;
      lastErrorAt = now().toISOString();
      consecutiveFailures++;
      if (kind !== "transient") {
        // auth/protocol/unexpected need a human or a code fix: do not hot-loop, wait for the next nightly run.
        log("error", "odometer.run.failed", { error: err, kind });
        armNightly();
        return;
      }
      if (retryCount < RETRY_DELAYS_MS.length) {
        const delay = RETRY_DELAYS_MS[retryCount++]!;
        log("warn", "odometer.run.retry", { error: err, retryInMs: delay });
        arm(delay);
        return;
      }
      if (retryCount === RETRY_DELAYS_MS.length) {
        retryCount++;
        log("error", "odometer.run.retries_exhausted", { error: err, consecutiveFailures, nextRetry: "hourly" });
      }
      // Long outage: keep trying hourly, but never later than the nightly run (which then takes over).
      if (now().getTime() + LONG_OUTAGE_RETRY_MS < nightlyAt()) arm(LONG_OUTAGE_RETRY_MS);
      else armNightly();
    }
  }

  function runOnce(): Promise<void> {
    if (stopped) return Promise.resolve();
    if (!current) {
      current = execute().finally(() => {
        current = null;
      });
    }
    return current;
  }

  return {
    start() {
      void runOnce();
    },
    runOnce,
    idle: () => current ?? Promise.resolve(),
    stop() {
      stopped = true;
      disarm();
    },
    status: () => ({
      enabled: true,
      running: current !== null,
      lastSuccessAt,
      lastErrorKind,
      lastErrorAt,
      nextRunAt: nextRunAt?.toISOString() ?? null,
      consecutiveFailures,
      failedDates: [...failedDates],
      idle: idleStatus,
    }),
  };
}

/** Stand-in used when scheduled jobs cannot run (e.g. no technical token): the service still starts and says why. */
export function disabledScheduler(reason: string, log: LogFn): Scheduler {
  return {
    start: () => log("warn", "odometer.disabled", { reason }),
    runOnce: () => Promise.resolve(),
    idle: () => Promise.resolve(),
    stop: () => {},
    status: () => ({
      enabled: false,
      reason,
      running: false,
      lastSuccessAt: null,
      lastErrorKind: null,
      lastErrorAt: null,
      nextRunAt: null,
      consecutiveFailures: 0,
      failedDates: [],
    }),
  };
}
