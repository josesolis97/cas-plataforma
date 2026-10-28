import { createDetector, type Detector, type DetectorDeps } from "../src/detector";
import type { Effect } from "../src/machine";
import { WaitStore } from "../src/store";
import type { DeviceInfo, GeofenceInfo, PositionInfo, TraccarReader } from "../src/traccar";

export const T0 = Date.UTC(2026, 9, 28, 10, 0, 0); // 10:00:00Z
export const MIN = 60_000;
export const SEC = 1_000;
export const at = (offsetMs: number): number => T0 + offsetMs;

export const INSIDE = { lat: -34.6, lon: -58.4 };
export const OUTSIDE = { lat: -35.5, lon: -58.4 };
/** Traccar WKT order: lat lon, radius in meters. */
export const CIRCLE = "CIRCLE (-34.6 -58.4, 200)";

export interface FakeReader extends TraccarReader {
  devices: DeviceInfo[];
  geofences: GeofenceInfo[];
  /** Positions by position id. */
  byId: Map<number, PositionInfo>;
  /** Replay history by device id. */
  history: Map<number, PositionInfo[]>;
  fail: { devices: Error | null; geofences: Error | null; positions: Error | null; replay: Map<number, Error> };
  calls: { devices: number; geofences: number; positions: number[][]; replay: number[] };
}

export function fakeReader(): FakeReader {
  const r: FakeReader = {
    devices: [],
    geofences: [],
    byId: new Map(),
    history: new Map(),
    fail: { devices: null, geofences: null, positions: null, replay: new Map() },
    calls: { devices: 0, geofences: 0, positions: [], replay: [] },
    async listDevices() {
      r.calls.devices++;
      if (r.fail.devices) throw r.fail.devices;
      return r.devices;
    },
    async listGeofences() {
      r.calls.geofences++;
      if (r.fail.geofences) throw r.fail.geofences;
      return r.geofences;
    },
    async positions(ids) {
      r.calls.positions.push([...ids]);
      if (r.fail.positions) throw r.fail.positions;
      return ids.map((id) => r.byId.get(id)).filter((p): p is PositionInfo => p !== undefined);
    },
    async replay(deviceId, from, to) {
      r.calls.replay.push(deviceId);
      const err = r.fail.replay.get(deviceId);
      if (err) throw err;
      return (r.history.get(deviceId) ?? []).filter((p) => p.fixTime >= from.getTime() && p.fixTime <= to.getTime());
    },
    async users() {
      return [];
    },
    async devicesOfUser() {
      return [];
    },
    async geofencesOfUser() {
      return [];
    },
  };
  return r;
}

export const device = (id: number, positionId: number | null): DeviceInfo => ({ id, name: `D${id}`, positionId });
export const geofenceInfo = (id: number, area = CIRCLE): GeofenceInfo => ({ id, name: `G${id}`, area });

let nextPos = 1000;
export function pos(deviceId: number, offsetMs: number, where: { lat: number; lon: number }, extra: Partial<PositionInfo> = {}): PositionInfo {
  return {
    id: nextPos++,
    deviceId,
    fixTime: at(offsetMs),
    serverTime: at(offsetMs) + 1000,
    valid: true,
    lat: where.lat,
    lon: where.lon,
    attributes: {},
    ...extra,
  };
}

/** Publishes a position as the device's latest (devices list + positions-by-id). */
export function publish(r: FakeReader, p: PositionInfo): PositionInfo {
  r.byId.set(p.id, p);
  const h = r.history.get(p.deviceId) ?? [];
  h.push(p);
  r.history.set(p.deviceId, h);
  const existing = r.devices.find((d) => d.id === p.deviceId);
  if (existing) existing.positionId = p.id;
  else r.devices.push(device(p.deviceId, p.id));
  return p;
}

export interface Rig {
  reader: FakeReader;
  store: WaitStore;
  detector: Detector;
  clock: { t: number };
  effects: Effect[];
  delays: number[];
  sleeps: number[];
  logs: { level: string; event: string; fields?: Record<string, unknown> }[];
  /** Runs one cycle with the clock at `offsetMs` from T0. */
  cycle(offsetMs: number): Promise<void>;
}

export function rig(over: Partial<DetectorDeps> = {}, store = new WaitStore(":memory:"), reader = fakeReader()): Rig {
  const clock = { t: T0 };
  const effects: Effect[] = [];
  const delays: number[] = [];
  const sleeps: number[] = [];
  const logs: Rig["logs"] = [];
  const detector = createDetector({
    reader,
    store,
    pollMs: 30 * SEC,
    gapFactor: 3,
    now: () => clock.t,
    log: (level, event, fields) => void logs.push({ level, event, fields }),
    setTimer: (_fn, ms) => {
      delays.push(ms);
      return delays.length;
    },
    clearTimer: () => {},
    sleep: async (ms) => void sleeps.push(ms),
    onEffects: (e) => void effects.push(...e),
    ...over,
  });
  return {
    reader,
    store,
    detector,
    clock,
    effects,
    delays,
    sleeps,
    logs,
    async cycle(offsetMs) {
      clock.t = at(offsetMs);
      await detector.runOnce();
    },
  };
}
