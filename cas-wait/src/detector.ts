import { createHash } from "node:crypto";
import { contains } from "./geo";
import type { LogFn } from "./log";
import {
  MAX_REPLAY_MS,
  processFixes,
  reconcile,
  tick,
  type ControlledGeofence,
  type Context,
  type DeviceState,
  type Effect,
  type Fix,
  type Wait,
} from "./machine";
import { abortableSleep } from "./sleep";
import type { WaitStore } from "./store";
import { TraccarError, type GeofenceInfo, type PositionInfo, type TraccarReader } from "./traccar";
import { parseWkt, type Area } from "./wkt";

/** Replays (position history) per cycle. */
const REPLAY_CAP = 40;
const REPLAY_GAP_MS = 250;
const TRANSIENT_BASE_MS = 30_000;
const TRANSIENT_MAX_MS = 5 * 60_000;
const AUTH_BACKOFF_MS = 15 * 60_000;
const PROTOCOL_BACKOFF_MS = 5 * 60_000;
/** An undelivered effect is retried this many times, or for this long, before it is dropped with an error log. */
export const MAX_OUTBOX_ATTEMPTS = 10;
export const MAX_OUTBOX_AGE_MS = 24 * 3_600_000;
const OUTBOX_BATCH = 100;

export type FailureKind = "transient" | "auth" | "protocol" | "unexpected";

/** Delay before the next cycle after `consecutiveFailures` failures in a row (>= 1). */
export function backoffMs(kind: FailureKind, consecutiveFailures: number): number {
  if (kind === "auth") return AUTH_BACKOFF_MS;
  if (kind === "protocol" || kind === "unexpected") return PROTOCOL_BACKOFF_MS;
  return Math.min(TRANSIENT_BASE_MS * 2 ** Math.max(0, consecutiveFailures - 1), TRANSIENT_MAX_MS);
}

export interface DetectorStatus {
  enabled: boolean;
  reason?: string;
  running: boolean;
  /** ISO time of the last cycle that finished without error. */
  lastSuccessAt: string | null;
  lastErrorKind: string | null;
  lastErrorAt: string | null;
  /** ISO time of the next armed run, null when none is armed. */
  nextRunAt: string | null;
  consecutiveFailures: number;
  /** Why an ENABLED detector is unhealthy: stuck in auth backoff, or no successful cycle for 5 poll intervals. */
  degraded: "auth" | "stalled" | null;
}

/** No successful cycle for more than this many poll intervals counts as stalled. */
export const STALL_POLLS = 5;

export interface Detector {
  /** Starts the first cycle (not awaited) and the loop. */
  start(): void;
  /** Runs now unless a cycle is in flight, in which case it joins that one. Never rejects. */
  runOnce(): Promise<void>;
  /** Resolves when no cycle is in flight. */
  idle(): Promise<void>;
  stop(): void;
  status(): DetectorStatus;
}

export interface DetectorDeps {
  reader: TraccarReader;
  store: WaitStore;
  pollMs: number;
  gapFactor: number;
  log: LogFn;
  /** Epoch ms clock. */
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** Pause between replays. The default wakes up early on shutdown. */
  sleep?: (ms: number) => Promise<void>;
  /** Shutdown signal; once aborted no new cycle starts. */
  signal?: AbortSignal;
  /**
   * Delivers an exceeded effect (the push dispatcher plugs in here). Effects are queued in the database together with
   * the wait change and removed only after this resolves; failures are retried on later cycles. At-least-once.
   */
  onEffects?: (effects: Effect[]) => void | Promise<void>;
  replayCap?: number;
}

/** A detector that does nothing; the HTTP API keeps working and health says why. */
export function createDisabledDetector(reason: string): Detector {
  return {
    start: () => {},
    runOnce: async () => {},
    idle: async () => {},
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
      degraded: null,
    }),
  };
}

const sameSet = (a: readonly number[], b: readonly number[]): boolean => a.length === b.length && [...a].sort().join() === [...b].sort().join();

export function createDetector(deps: DetectorDeps): Detector {
  const { reader, store, log } = deps;
  const now = deps.now ?? Date.now;
  const setTimer =
    deps.setTimer ??
    ((fn, ms) => {
      const t = setTimeout(fn, ms);
      t.unref();
      return t;
    });
  const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as NodeJS.Timeout));
  const sleep = deps.sleep ?? ((ms) => abortableSleep(ms, deps.signal));
  const replayCap = deps.replayCap ?? REPLAY_CAP;
  const loop = { pollMs: deps.pollMs, gapFactor: deps.gapFactor };

  /** WKT parsed once per (geofence, area text). `null` = unsupported shape. */
  const areas = new Map<number, { text: string; area: Area | null }>();
  /** geofence id -> hash of the unsupported area text already warned about (never the raw WKT). */
  const warnedShapes = new Map<number, string>();

  let current: Promise<void> | null = null;
  let timer: unknown = null;
  let nextRunAt: number | null = null;
  let stopped = false;
  let consecutiveFailures = 0;
  let lastSuccessAt: number | null = null;
  let lastErrorKind: string | null = null;
  let lastErrorAt: number | null = null;
  const createdAt = now();

  const aborted = (): boolean => stopped || deps.signal?.aborted === true;
  const throwIfAborted = (): void => {
    if (aborted()) throw new TraccarError("aborted", "detector stopped", "");
  };

  const disarm = (): void => {
    if (timer !== null) clearTimer(timer);
    timer = null;
    nextRunAt = null;
  };
  const arm = (ms: number): void => {
    disarm();
    if (aborted()) return;
    nextRunAt = now() + ms;
    timer = setTimer(() => void runOnce(), ms);
  };

  function areaOf(g: GeofenceInfo): Area | null {
    const memo = areas.get(g.id);
    if (memo && memo.text === g.area) return memo.area;
    const parsed = parseWkt(g.area);
    const area = parsed.ok ? parsed.area : null;
    areas.set(g.id, { text: g.area, area });
    return area;
  }

  const toFix = (p: PositionInfo): Fix => ({
    // An event cannot happen after the server received it: clamp devices that report a future clock.
    fixTime: p.serverTime !== null ? Math.min(p.fixTime, p.serverTime) : p.fixTime,
    valid: p.valid,
    lat: p.lat,
    lon: p.lon,
    attributes: p.attributes,
  });

  /** Persists the waits that changed (and queues their effects in the same transaction). */
  function persist(changed: Wait[], devices: { state: DeviceState; positionId: number }[], at: number, effects: Effect[] = []): void {
    if (changed.length === 0 && devices.length === 0 && effects.length === 0) return;
    store.applyBatch({ devices, waits: changed, effects: deps.onEffects ? effects : [] }, new Date(at));
  }

  /** Hands queued effects to the handler, oldest first. A failure keeps the row for a later cycle; never throws. */
  async function drainOutbox(): Promise<void> {
    if (!deps.onEffects) return;
    for (const row of store.outboxPending(OUTBOX_BATCH)) {
      if (aborted()) return;
      if (row.attempts >= MAX_OUTBOX_ATTEMPTS || now() - row.createdAt > MAX_OUTBOX_AGE_MS) {
        store.outboxDrop(row.id);
        log("error", "wait.outbox.dropped", { waitId: row.effect.wait.id, attempts: row.attempts, ageMs: now() - row.createdAt });
        continue;
      }
      store.outboxAttempt(row.id);
      try {
        await deps.onEffects([row.effect]);
        store.outboxDone(row.id);
      } catch (error) {
        log("warn", "wait.outbox.failed", { waitId: row.effect.wait.id, attempts: row.attempts + 1, error });
      }
    }
  }

  async function cycle(): Promise<void> {
    throwIfAborted();
    const nowMs = now();
    // Without a trustworthy fleet view nothing is concluded: no fixes, no tick, no closing.
    const devices = await reader.listDevices();
    const geofences = await reader.listGeofences();
    throwIfAborted();

    const infoById = new Map(geofences.map((g) => [g.id, g]));
    // Caches only keep what Traccar still lists.
    for (const id of [...areas.keys()]) if (!infoById.has(id)) areas.delete(id);
    for (const id of [...warnedShapes.keys()]) if (!infoById.has(id)) warnedShapes.delete(id);
    const evaluable: ControlledGeofence[] = [];
    const controlledIds = new Set<number>();
    /** Controlled geofences whose area cannot be evaluated: their waits stay open and frozen. */
    const frozenGeofences = new Set<number>();
    for (const c of store.controlledGeofences()) {
      const info = infoById.get(c.geofenceId);
      if (!info) {
        // Missing from Traccar's list: reconcile decides (and only against a non-empty list).
        controlledIds.add(c.geofenceId);
        continue;
      }
      const area = areaOf(info);
      if (!area) {
        // Not evaluable is not the same as not controlled: only an explicit un-control or a deletion closes waits.
        controlledIds.add(c.geofenceId);
        frozenGeofences.add(c.geofenceId);
        const hash = createHash("sha256").update(info.area).digest("hex").slice(0, 16);
        if (warnedShapes.get(info.id) !== hash) {
          warnedShapes.set(info.id, hash);
          log("warn", "wait.geofence.unsupported", { geofenceId: info.id });
        }
        continue;
      }
      controlledIds.add(c.geofenceId);
      evaluable.push({ id: c.geofenceId, area, thresholdMin: c.thresholdMin, controlledSince: c.controlledSince });
    }

    const sensors = store.allSensors();
    const cursors = store.allDevices();
    const sensorDevices = new Set(store.openWaits().filter((w) => w.mode === "sensor").map((w) => w.deviceId));

    // Latest position of the devices whose positionId moved.
    const moved = devices.filter((d) => d.positionId !== null && cursors.get(d.id)?.positionId !== d.positionId);
    const fetched = moved.length ? await reader.positions(moved.map((d) => d.positionId as number)) : [];
    throwIfAborted();
    const byPositionId = new Map(fetched.map((p) => [p.id, p]));
    // Devices we could not bring up to date this cycle: the clock must not judge their waits.
    const stale = new Set<number>(devices.filter((d) => d.positionId === null).map((d) => d.id));

    interface Plan {
      deviceId: number;
      positionId: number;
      state: DeviceState;
      latest: Fix;
      tier: 0 | 1 | 2;
    }
    const plans: Plan[] = [];
    for (const d of moved) {
      const p = byPositionId.get(d.positionId as number);
      if (!p || p.deviceId !== d.id) {
        stale.add(d.id); // not delivered: retried next cycle
        continue;
      }
      const state: DeviceState = cursors.get(d.id)?.state ?? { deviceId: d.id, fixTime: null, sensor: null, inside: [] };
      const latest = toFix(p);
      let tier: Plan["tier"] = 0;
      // Replay only helps with a cursor to start from and a gap the machine would actually walk through.
      if (state.fixTime !== null && latest.fixTime > state.fixTime && latest.fixTime - state.fixTime <= MAX_REPLAY_MS) {
        const nowInside = latest.valid ? evaluable.filter((g) => contains(g.area, latest.lat, latest.lon)).map((g) => g.id) : state.inside;
        if (!sameSet(nowInside, state.inside)) tier = 1;
        else if (sensorDevices.has(d.id)) tier = 2;
      }
      plans.push({ deviceId: d.id, positionId: d.positionId as number, state, latest, tier });
    }
    // Containment changes first (precise edges), then open sensor-mode waits (pulses between polls).
    plans.sort((a, b) => (a.tier === 0 ? 3 : a.tier) - (b.tier === 0 ? 3 : b.tier));
    const replayable = plans.filter((p) => p.tier !== 0);
    const replayIds = new Set(replayable.slice(0, replayCap).map((p) => p.deviceId));
    if (replayable.length > replayCap) log("warn", "wait.replay.capped", { wanted: replayable.length, cap: replayCap });

    let replays = 0;
    for (const plan of plans) {
      throwIfAborted();
      let fixes: Fix[] = [plan.latest];
      if (replayIds.has(plan.deviceId)) {
        if (replays > 0) {
          await sleep(REPLAY_GAP_MS);
          throwIfAborted();
        }
        replays++;
        try {
          const history = await reader.replay(plan.deviceId, new Date(plan.state.fixTime as number), new Date(plan.latest.fixTime));
          fixes = [...history.map(toFix), plan.latest];
          throwIfAborted(); // never touch the database after shutdown began
        } catch (error) {
          if (error instanceof TraccarError && (error.kind === "aborted" || error.kind === "auth")) throw error;
          // One device must not block the others; its cursor stays, so the next cycle retries it.
          log("warn", "wait.replay.failed", { deviceId: plan.deviceId, error });
          stale.add(plan.deviceId);
          continue;
        }
      }
      const sensor = sensors.get(plan.deviceId) ?? null;
      const ctx: Context = { geofences: evaluable, sensor, ...loop };
      const before = store.waitsForDevice(plan.deviceId);
      const result = processFixes(plan.state, before, fixes, ctx);
      const byId = new Map(before.map((w) => [w.id, w]));
      const changed = result.waits.filter((w) => w.id === null || JSON.stringify(byId.get(w.id)) !== JSON.stringify(w));
      persist(changed, [{ state: result.device, positionId: plan.positionId }], nowMs, result.effects);
    }

    // 2) clock-driven exceeded check, 3) fleet reconciliation: both over the persisted state.
    const open = store.openWaits().filter((w) => !stale.has(w.deviceId) && !frozenGeofences.has(w.geofenceId));
    const ticked = tick(open, nowMs, loop, store.lastCycleAt());
    const tickChanged = ticked.waits.filter((w, i) => w !== open[i]);
    persist(tickChanged, [], nowMs, ticked.effects);

    const stillOpen = store.openWaits();
    const reconciled = reconcile(
      stillOpen,
      {
        devices: { ok: true, ids: new Set(devices.map((d) => d.id)) },
        geofences: { ok: true, ids: new Set(geofences.map((g) => g.id)) },
        controlledGeofenceIds: controlledIds,
      },
      nowMs,
    );
    const reconChanged = reconciled.waits.filter((w, i) => w !== stillOpen[i]);
    persist(reconChanged, [], nowMs, reconciled.effects);

    store.setLastCycleAt(now());
    if (reconChanged.length) log("info", "wait.closed", { count: reconChanged.length });
  }

  function runOnce(): Promise<void> {
    if (current) return current;
    if (aborted()) return Promise.resolve();
    current = (async () => {
      let delay = deps.pollMs;
      try {
        await cycle();
        if (consecutiveFailures > 0) log("info", "wait.cycle.recovered", { after: consecutiveFailures });
        consecutiveFailures = 0;
        lastErrorKind = null;
        lastSuccessAt = now();
      } catch (error) {
        if (error instanceof TraccarError && error.kind === "aborted") return;
        const kind: FailureKind = error instanceof TraccarError ? (error.kind as FailureKind) : "unexpected";
        consecutiveFailures++;
        lastErrorKind = kind;
        lastErrorAt = now();
        delay = backoffMs(kind, consecutiveFailures);
        log(kind === "transient" ? "warn" : "error", "wait.cycle.failed", { kind, consecutiveFailures, retryInMs: delay, error });
      } finally {
        // Pending effects are retried every run, also while Traccar is failing.
        await drainOutbox().catch((error) => log("error", "wait.outbox.error", { error }));
        current = null;
        arm(delay);
      }
    })();
    return current;
  }

  return {
    start() {
      void runOnce();
    },
    runOnce,
    async idle() {
      while (current) await current;
    },
    stop() {
      stopped = true;
      disarm();
    },
    status() {
      return {
        enabled: true,
        running: current !== null,
        lastSuccessAt: lastSuccessAt === null ? null : new Date(lastSuccessAt).toISOString(),
        lastErrorKind,
        lastErrorAt: lastErrorAt === null ? null : new Date(lastErrorAt).toISOString(),
        nextRunAt: nextRunAt === null ? null : new Date(nextRunAt).toISOString(),
        consecutiveFailures,
        degraded:
          lastErrorKind === "auth" ? "auth" : now() - (lastSuccessAt ?? createdAt) > STALL_POLLS * deps.pollMs ? "stalled" : null,
      };
    },
  };
}
