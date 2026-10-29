import { createHash } from "node:crypto";
import { getOnly } from "./traccar";

/** How long a "no session" answer is reused. */
const NEGATIVE_TTL_MS = 3_000;

export interface UserSession {
  id: number;
  name: string;
  administrator: boolean;
  /** Traccar `readonly` user flag. */
  readonly: boolean;
  /** Traccar `deviceReadonly` user flag. */
  deviceReadonly: boolean;
}

/** Thrown when Traccar cannot be reached or answers with something unexpected (not a 401/403/404). */
export class UpstreamError extends Error {}

/** `fresh` skips the cache (writes must see revocations at once); a fresh success may refresh the cache. */
export interface Fresh {
  fresh?: boolean;
}

export interface UserTraccar {
  /** Resolves the caller by forwarding their cookie to GET /api/session; null when there is no valid session. */
  session(cookie: string | undefined, opts?: Fresh): Promise<UserSession | null>;
  /** Whether the user can see the device, asked with the USER's cookie (GET /api/devices?all=true). */
  canSeeDevice(cookie: string, deviceId: number, opts?: Fresh): Promise<boolean>;
  /** Every device the user can see (GET /api/devices?all=true), sorted by id. */
  visibleDevices(cookie: string): Promise<{ id: number; name: string }[]>;
  /** Every geofence the user can see (GET /api/geofences?all=true), sorted by id. */
  visibleGeofences(cookie: string): Promise<{ id: number; name: string }[]>;
  /** Whether the user can see the geofence. Traccar has no by-id filter, so this reads the user's list. */
  canSeeGeofence(cookie: string, geofenceId: number, opts?: Fresh): Promise<boolean>;
  /** The WKT area of a geofence the user can see ("" when Traccar sent none), null when the user cannot see it. */
  geofenceArea(cookie: string, geofenceId: number, opts?: Fresh): Promise<string | null>;
  /** Attributes of the device's latest position (GET /api/positions?deviceId=), null when there is none. */
  latestAttributes(cookie: string, deviceId: number): Promise<Record<string, unknown> | null>;
}

type Named = { id: number; name: string; area: string };
const plain = (list: Named[]): { id: number; name: string }[] => list.map(({ id, name }) => ({ id, name }));

export interface UserTraccarDeps {
  fetch: typeof fetch;
  traccarUrl: string;
  timeoutMs?: number;
  /** Clock in ms, replaceable for tests. */
  now?: () => number;
  /** How long a resolved session and its device and geofence lists are reused. Default 10 s. */
  cacheTtlMs?: number;
  /** Cache size bound; the oldest entry is evicted first. Default 500. */
  cacheMax?: number;
}

interface CacheEntry {
  session: UserSession;
  devices: Named[] | null;
  geofences: Named[] | null;
  expires: number;
}

/**
 * The user's cookie is used ONLY for GET /api/session, GET /api/devices, GET /api/geofences and GET /api/positions. The wrapped fetch rejects any other
 * method at runtime (see test/nowrites.test.ts for the static side of the guard).
 */
export function createUserTraccar(deps: UserTraccarDeps): UserTraccar {
  const send = getOnly(deps.fetch);
  const timeoutMs = deps.timeoutMs ?? 5000;
  const now = deps.now ?? Date.now;
  const ttl = deps.cacheTtlMs ?? 10_000;
  const max = deps.cacheMax ?? 500;
  // Keyed by a hash so the raw session cookie is never held as a map key. Only successful sessions are cached, for
  // a short time: a revoked session or a changed `readonly` flag takes at most one TTL to show up.
  const cache = new Map<string, CacheEntry>();
  // Failed lookups are remembered briefly too, so a client hammering with a dead cookie cannot turn every request into
  // a Traccar call. Only "no session" answers count; upstream errors are never cached.
  const rejected = new Map<string, number>();
  const rejectedFor = (cookie: string): boolean => {
    const k = keyOf(cookie);
    const until = rejected.get(k);
    if (until === undefined) return false;
    if (until <= now()) {
      rejected.delete(k);
      return false;
    }
    return true;
  };
  const reject = (cookie: string): null => {
    const k = keyOf(cookie);
    cache.delete(k);
    rejected.delete(k);
    for (const [key, until] of rejected) if (until <= now()) rejected.delete(key);
    while (rejected.size >= max) rejected.delete(rejected.keys().next().value as string);
    rejected.set(k, now() + NEGATIVE_TTL_MS);
    return null;
  };
  // Only the JSESSIONID value identifies the session: other cookies (analytics, theme) must not create new entries.
  const keyOf = (cookie: string): string => {
    const id = /(?:^|;\s*)JSESSIONID=([^;]*)/.exec(cookie)?.[1];
    return createHash("sha256").update(id ?? cookie).digest("hex");
  };
  const cached = (cookie: string): CacheEntry | null => {
    const k = keyOf(cookie);
    const e = cache.get(k);
    if (!e) return null;
    if (e.expires <= now()) {
      cache.delete(k);
      return null;
    }
    return e;
  };
  const remember = (cookie: string, session: UserSession): void => {
    const k = keyOf(cookie);
    cache.delete(k);
    for (const [key, e] of cache) if (e.expires <= now()) cache.delete(key);
    while (cache.size >= max) cache.delete(cache.keys().next().value as string);
    cache.set(k, { session, devices: null, geofences: null, expires: now() + ttl });
  };

  async function get(path: string, cookie: string): Promise<Response> {
    try {
      return await send(`${deps.traccarUrl}${path}`, {
        method: "GET",
        headers: { cookie, accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new UpstreamError("traccar unreachable");
    }
  }

  async function named(path: string, cookie: string): Promise<Named[] | null> {
    const res = await get(path, cookie);
    if (res.status === 401 || res.status === 403 || res.status === 404) return null;
    if (!res.ok) throw new UpstreamError(`traccar answered ${res.status}`);
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new UpstreamError("traccar returned an unreadable body");
    }
    if (!Array.isArray(body)) throw new UpstreamError("traccar returned an unexpected payload");
    return (body as { id?: unknown; name?: unknown; area?: unknown }[])
      .filter((d) => typeof d?.id === "number")
      .map((d) => ({ id: d.id as number, name: typeof d.name === "string" ? d.name : "", area: typeof d.area === "string" ? d.area : "" }))
      .sort((a, b) => a.id - b.id);
  }

  // Without `all`, Traccar lists only the entities LINKED to the user, even for administrators; with `all=true` an administrator
  // gets everything and anyone else gets the same permission-filtered list. So `all=true` is always safe and is what makes an
  // administrator see unlinked units. The `?id=` form always applies the permission filter and ignores `all`: never used here.
  async function devices(cookie: string, opts?: Fresh): Promise<Named[]> {
    const hit = cached(cookie);
    if (hit?.devices && !opts?.fresh) return hit.devices;
    const list = (await named("/api/devices?all=true", cookie)) ?? [];
    if (hit) hit.devices = list;
    return list;
  }

  // A fresh read replaces the cached list, so the visibility check and the shape check of one write cost one call.
  async function geofences(cookie: string, opts?: Fresh): Promise<Named[]> {
    const hit = cached(cookie);
    if (hit?.geofences && !opts?.fresh) return hit.geofences;
    const list = (await named("/api/geofences?all=true", cookie)) ?? [];
    if (hit) hit.geofences = list;
    return list;
  }

  return {
    async session(cookie, opts) {
      if (!cookie) return null;
      if (rejectedFor(cookie)) return null;
      const hit = opts?.fresh ? null : cached(cookie);
      if (hit) return hit.session;
      const res = await get("/api/session", cookie);
      if (res.status === 401 || res.status === 403 || res.status === 404) {
        return reject(cookie);
      }
      if (!res.ok) throw new UpstreamError(`traccar answered ${res.status}`);
      const u = (await res.json().catch(() => null)) as Partial<UserSession> | null;
      if (!u || typeof u.id !== "number") return reject(cookie);
      const session: UserSession = {
        id: u.id,
        name: String(u.name ?? ""),
        administrator: u.administrator === true,
        readonly: u.readonly === true,
        deviceReadonly: u.deviceReadonly === true,
      };
      remember(cookie, session);
      return session;
    },

    async canSeeDevice(cookie, deviceId, opts) {
      return (await devices(cookie, opts)).some((d) => d.id === deviceId);
    },

    async visibleDevices(cookie) {
      return plain(await devices(cookie))
    },

    async visibleGeofences(cookie) {
      return plain(await geofences(cookie));
    },

    async canSeeGeofence(cookie, geofenceId, opts) {
      return (await geofences(cookie, opts)).some((g) => g.id === geofenceId);
    },

    async geofenceArea(cookie, geofenceId, opts) {
      return (await geofences(cookie, opts)).find((g) => g.id === geofenceId)?.area ?? null;
    },

    async latestAttributes(cookie, deviceId) {
      const res = await get(`/api/positions?deviceId=${deviceId}`, cookie);
      if (res.status === 401 || res.status === 403 || res.status === 404) return null;
      if (!res.ok) throw new UpstreamError(`traccar answered ${res.status}`);
      const body = (await res.json().catch(() => null)) as unknown;
      if (!Array.isArray(body)) throw new UpstreamError("traccar returned an unexpected payload");
      type Pos = { id?: unknown; deviceId?: unknown; fixTime?: unknown; attributes?: unknown };
      const mine = (body as Pos[]).filter((p) => p?.deviceId === deviceId);
      const time = (p: Pos): number => (typeof p.fixTime === "string" ? Date.parse(p.fixTime) || 0 : 0);
      const latest = mine.reduce<Pos | null>((best, p) => (best === null || time(p) >= time(best) ? p : best), null);
      const a = latest?.attributes;
      return typeof a === "object" && a !== null && !Array.isArray(a) ? (a as Record<string, unknown>) : null;
    },
  };
}
