import type { Area } from "../src/wkt";
import type { SensorConfig } from "../src/sensor";
import { processFixes, type Context, type ControlledGeofence, type DeviceState, type Effect, type Fix, type Wait } from "../src/machine";

export const T0 = Date.UTC(2026, 9, 28, 10, 0, 0); // 10:00:00Z
export const MIN = 60_000;
export const SEC = 1_000;
export const HOUR = 60 * MIN;

export const at = (offsetMs: number): number => T0 + offsetMs;

export const INSIDE = { lat: -34.6, lon: -58.4 };
export const OUTSIDE = { lat: -35.5, lon: -58.4 };
const CIRCLE: Area = { shape: "circle", lat: -34.6, lon: -58.4, radiusM: 200 };
export const POLY_ONLY_G2: Area = { shape: "circle", lat: -34.6, lon: -58.4, radiusM: 500 }; // overlaps G1

export const geofence = (id: number, thresholdMin = 30, area: Area = CIRCLE): ControlledGeofence => ({ id, area, thresholdMin });

export const SENSOR_EQ: SensorConfig = { attributeKey: "door", triggerKind: "equals", triggerValue: "true" };
export const SENSOR_RISING: SensorConfig = { attributeKey: "door", triggerKind: "rising", triggerValue: "true" };

export const ctx = (over: Partial<Context> = {}): Context => ({
  geofences: [geofence(1)],
  sensor: null,
  pollMs: 30 * SEC,
  gapFactor: 3,
  ...over,
});

export const device = (over: Partial<DeviceState> = {}): DeviceState => ({
  deviceId: 7,
  fixTime: null,
  sensorValue: null,
  inside: [],
  ...over,
});

export const fix = (offsetMs: number, where: { lat: number; lon: number }, extra: Partial<Fix> = {}): Fix => ({
  fixTime: at(offsetMs),
  valid: true,
  lat: where.lat,
  lon: where.lon,
  ...extra,
});

export const door = (v: boolean | null): Record<string, unknown> => (v === null ? {} : { door: v });

export interface World {
  device: DeviceState;
  waits: Wait[];
  effects: Effect[];
}

export const world = (): World => ({ device: device(), waits: [], effects: [] });

/** Feeds fixes through the machine, accumulating effects. */
export function feed(w: World, fixes: Fix[], c: Context = ctx()): World {
  const r = processFixes(w.device, w.waits, fixes, c);
  return { device: r.device, waits: r.waits, effects: [...w.effects, ...r.effects] };
}

export const open = (w: World, geofenceId = 1): Wait | undefined => w.waits.find((x) => x.status === "open" && x.geofenceId === geofenceId);
export const forGeofence = (w: World, geofenceId = 1): Wait[] => w.waits.filter((x) => x.geofenceId === geofenceId);
