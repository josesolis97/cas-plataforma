import type { AddressInfo } from "node:net";
import { createDisabledDetector, type Detector } from "../src/detector";
import { createApp, type AppDeps, type Route } from "../src/server";
import { UpstreamError, type Fresh, type UserSession, type UserTraccar } from "../src/session";
import { WaitStore } from "../src/store";

export const PUBLIC_URL = "https://gps.test";
export const NOW = new Date("2026-10-28T15:00:00.000Z");
export const P = "/wait-api";

const session = (id: number, name: string, flags: Partial<UserSession> = {}): UserSession => ({
  id,
  name,
  administrator: false,
  readonly: false,
  deviceReadonly: false,
  ...flags,
});

export const DEVICES = [
  { id: 1, name: "Alfa" },
  { id: 2, name: "Beta" },
  { id: 3, name: "Gamma" },
];
export const GEOFENCES = [
  { id: 10, name: "Dock" },
  { id: 11, name: "Yard" },
  { id: 12, name: "Route" },
  { id: 13, name: "Donut" },
];
/** Geofences 10, 12 and 13 are visible to everybody except `x`; 11 is visible to nobody. */
export const AREAS: Record<number, string> = {
  10: "CIRCLE (-34.6 -58.4, 200)",
  11: "CIRCLE (-34.7 -58.5, 100)",
  12: "LINESTRING (-34.6 -58.4, -34.7 -58.5)",
  13: "POLYGON ((0 0, 0 10, 10 10, 10 0, 0 0), (2 2, 2 4, 4 4, 4 2, 2 2))",
};
const VISIBLE_GEOFENCES = [10, 12, 13];

/**
 * Cookies: `w` writer, `r` readonly, `d` deviceReadonly only, `a` administrator, `ar` readonly administrator,
 * `x` writer that sees nothing. Everybody except `x` sees devices 1-2 and geofences 10, 12, 13.
 */
export const COOKIES = { w: "JSESSIONID=w", r: "JSESSIONID=r", d: "JSESSIONID=d", a: "JSESSIONID=a", ar: "JSESSIONID=ar", x: "JSESSIONID=x" } as const;

export interface FakeUser extends UserTraccar {
  down: boolean;
  crash: Error | null;
  calls: { fn: string; id?: number; fresh: boolean }[];
  /** Attributes of each device's latest position, by device id. */
  attributes: Record<number, Record<string, unknown> | null>;
}

export function fakeUser(): FakeUser {
  const sessions: Record<string, UserSession> = {
    [COOKIES.w]: session(10, "Writer"),
    [COOKIES.r]: session(11, "Reader", { readonly: true }),
    [COOKIES.d]: session(12, "DevRO", { deviceReadonly: true }),
    [COOKIES.a]: session(13, "Admin", { administrator: true }),
    [COOKIES.ar]: session(14, "AdminRO", { administrator: true, readonly: true }),
    [COOKIES.x]: session(15, "Nobody"),
  };
  const sees = (cookie: string) => cookie !== COOKIES.x;
  const guard = (u: FakeUser) => {
    if (u.crash) throw u.crash;
    if (u.down) throw new UpstreamError("traccar unreachable");
  };
  const user: FakeUser = {
    down: false,
    crash: null,
    calls: [],
    attributes: {
      1: { puertaCarga: true, enganchado: false, in1: 1, io252: 0, power: 12.6, driverUniqueId: "abc", motion: true },
      2: null,
    },
    async session(cookie: string | undefined, opts?: Fresh) {
      user.calls.push({ fn: "session", fresh: opts?.fresh === true });
      guard(user);
      return (cookie && sessions[cookie]) || null;
    },
    async canSeeDevice(cookie: string, deviceId: number, opts?: Fresh) {
      user.calls.push({ fn: "canSeeDevice", id: deviceId, fresh: opts?.fresh === true });
      guard(user);
      return sees(cookie) && DEVICES.slice(0, 2).some((d) => d.id === deviceId);
    },
    async visibleDevices(cookie: string) {
      user.calls.push({ fn: "visibleDevices", fresh: false });
      guard(user);
      return sees(cookie) ? DEVICES.slice(0, 2) : [];
    },
    async visibleGeofences(cookie: string) {
      user.calls.push({ fn: "visibleGeofences", fresh: false });
      guard(user);
      return sees(cookie) ? GEOFENCES.filter((g) => VISIBLE_GEOFENCES.includes(g.id)) : [];
    },
    async canSeeGeofence(cookie: string, geofenceId: number, opts?: Fresh) {
      user.calls.push({ fn: "canSeeGeofence", id: geofenceId, fresh: opts?.fresh === true });
      guard(user);
      return sees(cookie) && VISIBLE_GEOFENCES.includes(geofenceId);
    },
    async geofenceArea(cookie: string, geofenceId: number, opts?: Fresh) {
      user.calls.push({ fn: "geofenceArea", id: geofenceId, fresh: opts?.fresh === true });
      guard(user);
      return sees(cookie) && VISIBLE_GEOFENCES.includes(geofenceId) ? (AREAS[geofenceId] ?? "") : null;
    },
    async latestAttributes(_cookie: string, deviceId: number) {
      user.calls.push({ fn: "latestAttributes", id: deviceId, fresh: false });
      guard(user);
      return user.attributes[deviceId] ?? null;
    },
  };
  return user;
}

export interface Reply {
  status: number;
  headers: Headers;
  json: any;
}

export interface Harness {
  store: WaitStore;
  user: FakeUser;
  logs: { level: string; event: string; fields?: Record<string, unknown> }[];
  base: string;
  call(method: string, path: string, opts?: { cookie?: string; body?: unknown; headers?: Record<string, string>; json?: boolean }): Promise<Reply>;
}

export async function withApp(
  fn: (h: Harness) => Promise<void>,
  opts: { routes?: Route[]; detector?: Pick<Detector, "status">; deps?: Partial<AppDeps> } = {},
): Promise<void> {
  const user = fakeUser();
  const logs: Harness["logs"] = [];
  const store = new WaitStore(":memory:");
  const app = createApp({
    store,
    user,
    detector: opts.detector ?? createDisabledDetector("WAIT_TRACCAR_TOKEN is not set"),
    routes: opts.routes ?? [],
    publicUrl: PUBLIC_URL,
    tz: "America/Argentina/Buenos_Aires",
    now: () => NOW,
    log: (level, event, fields) => void logs.push({ level, event, fields }),
    ...(opts.deps ?? {}),
  });
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const call: Harness["call"] = async (method, path, o = {}) => {
    const headers: Record<string, string> = { origin: PUBLIC_URL, ...(o.headers ?? {}) };
    if (headers.origin === "") delete headers.origin; // "" in a test means: send no Origin at all
    if (o.cookie) headers.cookie = o.cookie;
    let body: string | undefined;
    if (o.body !== undefined) {
      body = typeof o.body === "string" ? o.body : JSON.stringify(o.body);
      if (o.json !== false) headers["content-type"] ??= "application/json";
    }
    const res = await fetch(`${base}${path}`, { method, headers, body });
    const text = await res.text();
    const isJson = (res.headers.get("content-type") ?? "").startsWith("application/json");
    return { status: res.status, headers: res.headers, json: isJson && text ? JSON.parse(text) : null };
  };
  try {
    await fn({ store, user, logs, base, call });
  } finally {
    await new Promise((r) => app.close(r));
    try {
      store.close();
    } catch {
      /* already closed by a test */
    }
  }
}
