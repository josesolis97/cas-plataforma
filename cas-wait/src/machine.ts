/**
 * Pure wait state machine. No I/O, no clock: every function receives the time it needs. Times are epoch
 * milliseconds. Inputs are never mutated; results hold fresh objects.
 *
 * `processFixes`/`step` handle one device's positions, `tick` runs the clock-driven exceeded check over open
 * waits, and `reconcile` closes waits whose geofence or device disappeared or stopped being controlled.
 */

import { contains } from "./geo";
import { evaluateSensor, readAttribute, type SensorConfig } from "./sensor";
import type { Area } from "./wkt";

/** Re-entry up to this long after an exit merges into the same wait (inclusive). */
export const MERGE_WINDOW_MS = 10 * 60_000;
/** An exceeded crossing detected late on a wait older than this never pushes. */
export const STALE_PUSH_MS = 6 * 3_600_000;
/** More than this since the last position of any kind marks an open wait "sin señal". */
export const NO_SIGNAL_MS = 2 * 3_600_000;
/** Longest normal poll backoff (5 min): a gap up to this between cycles is not an outage. */
export const MIN_OUTAGE_MS = 5 * 60_000;
/** A replay gap longer than this processes only the latest fix. */
export const MAX_REPLAY_MS = 6 * 3_600_000;

export type EndReason = "exit" | "closed_by_config" | "device_removed";

export interface Wait {
  /** Assigned by the store; null until persisted. */
  id: number | null;
  deviceId: number;
  geofenceId: number;
  status: "open" | "closed";
  mode: "sensor" | "geofence";
  startedAt: number;
  sensorAt: number | null;
  endedAt: number | null;
  endReason: EndReason | null;
  /** Snapshot taken when the wait opened; never changes afterwards. */
  thresholdMin: number;
  exceededAt: number | null;
  exceededNotifiedAt: number | null;
  sinOperacion: boolean;
  mergeCount: number;
  lowConfidence: boolean;
  lastInsideAt: number | null;
}

/** Per-device cursor, persisted between cycles. */
export interface DeviceState {
  deviceId: number;
  /** fixTime of the last position received, of any kind. Null = never seen. */
  fixTime: number | null;
  /** Previous sensor value, keyed by the attribute it was read from. Null when no sensor is configured. */
  sensor: { key: string; value: string | null } | null;
  /** Controlled geofences the last valid fix was inside. */
  inside: number[];
}

export interface Fix {
  fixTime: number;
  valid: boolean;
  lat: number;
  lon: number;
  attributes?: Record<string, unknown>;
}

export interface ControlledGeofence {
  id: number;
  area: Area;
  thresholdMin: number;
  /** When the geofence became controlled. A unit already inside at that moment is not a genuine entry. */
  controlledSince?: number;
}

export interface Context {
  /** ONLY controlled geofences. Anything else never opens a wait. */
  geofences: readonly ControlledGeofence[];
  sensor: SensorConfig | null;
  pollMs: number;
  gapFactor: number;
}

export interface Effect {
  type: "exceeded";
  wait: Wait;
  /** False when the exceeded state is recorded for the report only (stale or late). */
  push: boolean;
}

export interface StepResult {
  device: DeviceState;
  waits: Wait[];
  effects: Effect[];
}

const limitOf = (w: Wait): number => w.startedAt + w.thresholdMin * 60_000;

/** Records the crossing at the limit. Called only when the crossing is observed late, so it never pushes. */
function markExceededSilently(w: Wait, effects: Effect[]): void {
  if (w.exceededAt !== null) return;
  w.exceededAt = limitOf(w);
  effects.push({ type: "exceeded", wait: { ...w }, push: false });
}

function fireSensor(w: Wait, fixTime: number, effects: Effect[]): void {
  w.sensorAt = fixTime;
  w.mode = "sensor";
  // Crossing before sensor_at but only observed now: report-only, no push (WD-13).
  if (w.exceededAt === null && fixTime > limitOf(w)) markExceededSilently(w, effects);
}

/** Fixes in fixTime order, dropping anything at or before the cursor and duplicate times (first wins). */
export function orderFixes(fixes: readonly Fix[], cursor: number | null): Fix[] {
  const sorted = fixes.map((f, i) => ({ f, i })).sort((a, b) => a.f.fixTime - b.f.fixTime || a.i - b.i);
  const out: Fix[] = [];
  let last = cursor;
  for (const { f } of sorted) {
    if (last !== null && f.fixTime <= last) continue;
    out.push(f);
    last = f.fixTime;
  }
  return out;
}

export function step(deviceIn: DeviceState, waitsIn: readonly Wait[], fix: Fix, ctx: Context): StepResult {
  if (deviceIn.fixTime !== null && fix.fixTime <= deviceIn.fixTime) {
    return { device: deviceIn, waits: [...waitsIn], effects: [] };
  }
  const waits = waitsIn.map((w) => ({ ...w }));
  const effects: Effect[] = [];
  const previousFix = deviceIn.fixTime;
  // A fix whose coordinates are not finite carries no position: it is as good as invalid.
  const valid = fix.valid && Number.isFinite(fix.lat) && Number.isFinite(fix.lon);

  // Sensor value bookkeeping: evaluated on every fix, valid or not. A missing attribute keeps the last known value.
  let sensorFired = false;
  let sensor: DeviceState["sensor"] = null;
  if (ctx.sensor) {
    // The stored value only counts for the key it was read from; a key change or removal starts from unknown.
    const previous = deviceIn.sensor && deviceIn.sensor.key === ctx.sensor.attributeKey ? deviceIn.sensor.value : null;
    const res = evaluateSensor(ctx.sensor, previous, readAttribute(fix.attributes, ctx.sensor.attributeKey));
    sensorFired = res.fired;
    sensor = { key: ctx.sensor.attributeKey, value: res.value ?? previous };
  }

  const lowGap = previousFix === null || fix.fixTime - previousFix > ctx.gapFactor * ctx.pollMs;
  let inside = deviceIn.inside;

  for (const g of ctx.geofences) {
    const openWait = waits.find((w) => w.status === "open" && w.deviceId === deviceIn.deviceId && w.geofenceId === g.id);
    // An invalid fix never changes containment: keep what we last knew.
    const nowInside = valid ? contains(g.area, fix.lat, fix.lon) : openWait !== undefined;

    if (nowInside && !openWait) {
      const candidate = latestWait(waits, deviceIn.deviceId, g.id);
      let w: Wait;
      if (
        candidate &&
        candidate.status === "closed" &&
        candidate.endReason === "exit" &&
        candidate.endedAt !== null &&
        fix.fixTime - candidate.endedAt <= MERGE_WINDOW_MS
      ) {
        w = candidate;
        w.status = "open";
        w.endedAt = null;
        w.endReason = null;
        w.sinOperacion = false;
        w.mergeCount += 1;
        w.lastInsideAt = fix.fixTime;
      } else {
        w = {
          id: null,
          deviceId: deviceIn.deviceId,
          geofenceId: g.id,
          status: "open",
          mode: ctx.sensor ? "sensor" : "geofence",
          startedAt: fix.fixTime,
          sensorAt: null,
          endedAt: null,
          endReason: null,
          thresholdMin: g.thresholdMin,
          exceededAt: null,
          exceededNotifiedAt: null,
          sinOperacion: false,
          mergeCount: 0,
          lowConfidence: lowGap || (g.controlledSince !== undefined && previousFix !== null && g.controlledSince > previousFix),
          lastInsideAt: fix.fixTime,
        };
        waits.push(w);
      }
      applySensor(w, ctx, sensorFired, fix.fixTime, effects);
    } else if (nowInside && openWait) {
      openWait.lastInsideAt = fix.fixTime;
      applySensor(openWait, ctx, sensorFired, fix.fixTime, effects);
    } else if (!nowInside && openWait) {
      openWait.status = "closed";
      openWait.endedAt = fix.fixTime;
      openWait.endReason = "exit";
      openWait.sinOperacion = openWait.mode === "sensor" && openWait.sensorAt === null;
      // Left without anyone having seen the crossing: record it for the report, never push for a closed wait.
      if (openWait.sensorAt === null && fix.fixTime > limitOf(openWait)) markExceededSilently(openWait, effects);
    }
  }

  if (valid) inside = ctx.geofences.filter((g) => contains(g.area, fix.lat, fix.lon)).map((g) => g.id);

  return {
    device: { deviceId: deviceIn.deviceId, fixTime: fix.fixTime, sensor, inside },
    waits,
    effects,
  };
}

/** Keeps the wait's mode in line with the current sensor config and fires the sensor if it just triggered. */
function applySensor(w: Wait, ctx: Context, fired: boolean, fixTime: number, effects: Effect[]): void {
  if (w.sensorAt !== null) return;
  w.mode = ctx.sensor ? "sensor" : "geofence";
  if (ctx.sensor && fired) fireSensor(w, fixTime, effects);
}

function latestWait(waits: Wait[], deviceId: number, geofenceId: number): Wait | undefined {
  let best: Wait | undefined;
  for (const w of waits) {
    if (w.deviceId !== deviceId || w.geofenceId !== geofenceId) continue;
    if (!best || w.startedAt >= best.startedAt) best = w;
  }
  return best;
}

/** Orders the batch, applies the replay cap and runs each fix through `step`. */
export function processFixes(device: DeviceState, waits: readonly Wait[], fixes: readonly Fix[], ctx: Context): StepResult {
  let ordered = orderFixes(fixes, device.fixTime);
  const first = ordered[0];
  const last = ordered[ordered.length - 1];
  if (device.fixTime !== null && first && last && last.fixTime - device.fixTime > MAX_REPLAY_MS) ordered = [last];
  let state: StepResult = { device, waits: [...waits], effects: [] };
  for (const f of ordered) {
    const r = step(state.device, state.waits, f, ctx);
    state = { device: r.device, waits: r.waits, effects: [...state.effects, ...r.effects] };
  }
  return state;
}

/**
 * Clock-driven exceeded check over open waits. A wait is exceeded when it is strictly past its snapshot limit
 * with no sensor yet. `lastCycleAt` is the end of the previous successful cycle (null on a cold start).
 *
 * The push is suppressed only for a crossing that fell inside an OUTAGE (the gap since `lastCycleAt` is longer
 * than max(gapFactor x poll, 5 min), or there was no previous cycle) on a wait that is already older than 6 h
 * at this detection. A short restart, a normal backoff, or a long-threshold wait crossed during normal
 * operation still pushes once. Suppressed crossings are recorded as exceeded for the report only.
 */
export function tick(
  waitsIn: readonly Wait[],
  now: number,
  ctx: Pick<Context, "pollMs" | "gapFactor">,
  lastCycleAt: number | null,
): { waits: Wait[]; effects: Effect[] } {
  const effects: Effect[] = [];
  const tolerance = Math.max(ctx.gapFactor * ctx.pollMs, MIN_OUTAGE_MS);
  const waits = waitsIn.map((w) => {
    if (w.status !== "open" || w.sensorAt !== null || w.exceededAt !== null) return w;
    const limit = limitOf(w);
    if (now <= limit) return w;
    const next = { ...w, exceededAt: limit };
    const outage = lastCycleAt === null || (now - lastCycleAt > tolerance && limit > lastCycleAt);
    const stale = outage && now - w.startedAt > STALE_PUSH_MS;
    if (!stale) next.exceededNotifiedAt = now;
    effects.push({ type: "exceeded", wait: { ...next }, push: !stale });
    return next;
  });
  return { waits, effects };
}

export interface FleetView {
  devices: { ok: boolean; ids: ReadonlySet<number> };
  geofences: { ok: boolean; ids: ReadonlySet<number> };
  /** From the local config; reliable even when the Traccar fetch failed. */
  controlledGeofenceIds: ReadonlySet<number>;
}

/**
 * Closes open waits whose device left the fleet (device_removed) or whose geofence was deleted or is no longer
 * controlled (closed_by_config). Absence only counts against a successful, NON-EMPTY fetch.
 */
export function reconcile(waitsIn: readonly Wait[], view: FleetView, now: number): { waits: Wait[]; effects: Effect[] } {
  const effects: Effect[] = [];
  const devicesTrusted = view.devices.ok && view.devices.ids.size > 0;
  const geofencesTrusted = view.geofences.ok && view.geofences.ids.size > 0;
  const waits = waitsIn.map((w) => {
    if (w.status !== "open") return w;
    let reason: EndReason | null = null;
    if (devicesTrusted && !view.devices.ids.has(w.deviceId)) reason = "device_removed";
    else if (!view.controlledGeofenceIds.has(w.geofenceId) || (geofencesTrusted && !view.geofences.ids.has(w.geofenceId))) {
      reason = "closed_by_config";
    }
    if (!reason) return w;
    const closed = { ...w, status: "closed" as const, endedAt: now, endReason: reason };
    // Closed past the limit with nobody having seen the crossing: record it for the report, never push.
    if (closed.exceededAt === null && closed.sensorAt === null && now > limitOf(closed)) markExceededSilently(closed, effects);
    return closed;
  });
  return { waits, effects };
}

/** An open wait is "sin señal" when the last position received (any kind) is more than 2 h old. */
export function isNoSignal(lastPositionAt: number | null, now: number): boolean {
  return lastPositionAt !== null && now - lastPositionAt > NO_SIGNAL_MS;
}

export interface Derived {
  waitMs: number;
  operationMs: number | null;
  stayMs: number;
}

export function derive(w: Wait, now: number): Derived {
  const end = w.endedAt ?? now;
  return {
    waitMs: (w.sensorAt ?? end) - w.startedAt,
    operationMs: w.sensorAt !== null ? end - w.sensorAt : null,
    stayMs: end - w.startedAt,
  };
}
