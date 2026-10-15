import { addDays, dateRange, dayRange, localDate, nextLocalMidnight } from "./localdate";
import type { LogFn } from "./log";
import type { OdometerStore } from "./store";
import { TraccarError, type TraccarReader } from "./traccar";

/** Waits before retrying after a transient failure; once exhausted the next nightly run is the retry. */
export const RETRY_DELAYS_MS = [1 * 60_000, 5 * 60_000, 15 * 60_000] as const;
/** The nightly run starts a few minutes after midnight so Traccar has closed the previous day. */
const NIGHTLY_OFFSET_MS = 5 * 60_000;
/** Pause between two backfilled dates so a 90-day first launch does not hammer Traccar. */
const BACKFILL_GAP_MS = 250;

export interface SchedulerStatus {
  enabled: boolean;
  reason?: string;
  running: boolean;
  /** ISO time of the last run that finished without errors. */
  lastSuccessAt: string | null;
  /** Kind of the last failed run (`transient|auth|protocol|unexpected`), cleared by the next success. */
  lastErrorKind: string | null;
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
  sleep?: (ms: number) => Promise<void>;
  /** Shutdown signal; once aborted no new work starts. */
  signal?: AbortSignal;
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
  const sleep = deps.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms).unref()));

  let current: Promise<void> | null = null;
  let timer: unknown = null;
  let stopped = false;
  let failures = 0;
  let lastSuccessAt: string | null = null;
  let lastErrorKind: string | null = null;

  const arm = (ms: number): void => {
    if (timer !== null) clearTimer(timer);
    timer = stopped ? null : setTimer(() => void runOnce(), ms);
  };
  const armNightly = (): void => {
    failures = 0;
    arm(nextLocalMidnight(now(), tz).getTime() + NIGHTLY_OFFSET_MS - now().getTime());
  };

  const throwIfAborted = (): void => {
    if (deps.signal?.aborted) throw new TraccarError("aborted", "scheduler stopped", "");
  };

  /** Seeds the shared trip meter of devices that have none. No trip is created; a device without position is skipped. */
  async function seedMeters(ids: number[]): Promise<void> {
    for (const id of store.missingMeters(ids)) {
      throwIfAborted();
      const pos = await reader.latestPosition(id);
      if (pos) store.seedMeter(id, { km: pos.km, source: pos.source, positionId: pos.positionId }, now().toISOString());
    }
  }

  /** Fills every date in [today - backfill, yesterday]; completed dates are only topped up for new devices. */
  async function catchUp(ids: number[]): Promise<number> {
    const today = localDate(now(), tz);
    const from = addDays(today, -deps.backfillDays);
    const to = addDays(today, -1);
    const completed = new Set(store.completedDates(from, to));
    let recorded = 0;
    let fetched = false;
    for (const date of dateRange(from, to)) {
      const wanted = completed.has(date) ? store.missingDevices(date, ids) : ids;
      if (wanted.length === 0) continue;
      throwIfAborted();
      if (fetched) await sleep(BACKFILL_GAP_MS);
      fetched = true;
      const range = dayRange(date, tz);
      // summaryFor throws if any chunk fails, so a day is only recorded (and marked complete) when all chunks arrived.
      const rows = await reader.summaryFor(wanted, range.from, range.to);
      store.recordDay(date, [...rows].map(([deviceId, r]) => ({ deviceId, km: r.km, source: r.source })), now().toISOString());
      recorded++;
    }
    return recorded;
  }

  async function execute(): Promise<void> {
    if (timer !== null) clearTimer(timer);
    timer = null;
    try {
      throwIfAborted();
      const ids = await reader.listDevices();
      // An empty list would "complete" every day with nothing; treat it as a failed read instead.
      if (ids.length === 0) throw new TraccarError("transient", "Traccar returned no devices", "/api/devices");
      await seedMeters(ids);
      const days = await catchUp(ids);
      lastSuccessAt = now().toISOString();
      lastErrorKind = null;
      log("info", "odometer.run.done", { devices: ids.length, daysRecorded: days });
      armNightly();
    } catch (err) {
      if (err instanceof TraccarError && err.kind === "aborted") return;
      const kind = err instanceof TraccarError ? err.kind : "unexpected";
      lastErrorKind = kind;
      if (kind === "transient" && failures < RETRY_DELAYS_MS.length) {
        const delay = RETRY_DELAYS_MS[failures++]!;
        log("warn", "odometer.run.retry", { error: err, retryInMs: delay });
        arm(delay);
        return;
      }
      // auth/protocol/unexpected need a human or a code fix: do not hot-loop, wait for the next nightly run.
      log(kind === "transient" ? "warn" : "error", "odometer.run.failed", { error: err, kind });
      armNightly();
    }
  }

  function runOnce(): Promise<void> {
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
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
    status: () => ({ enabled: true, running: current !== null, lastSuccessAt, lastErrorKind }),
  };
}

/** Stand-in used when scheduled jobs cannot run (e.g. no technical token): the service still starts and says why. */
export function disabledScheduler(reason: string, log: LogFn): Scheduler {
  return {
    start: () => log("warn", "odometer.disabled", { reason }),
    runOnce: () => Promise.resolve(),
    idle: () => Promise.resolve(),
    stop: () => {},
    status: () => ({ enabled: false, reason, running: false, lastSuccessAt: null, lastErrorKind: null }),
  };
}
