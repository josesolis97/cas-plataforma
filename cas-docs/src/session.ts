import { createHash } from "node:crypto";
import { getOnly } from "./traccar";

export interface UserSession {
  id: number;
  name: string;
  administrator: boolean;
  /** Traccar `readonly` user flag. */
  readonly: boolean;
  /** Traccar `deviceReadonly` user flag. */
  deviceReadonly: boolean;
  /** Traccar user attribute `casTrips` (see `casTrips`): enables the Trips feature. No admin bypass. */
  casTrips: boolean;
}

/** A geofence as Traccar describes it; `area` is the raw WKT ("" when Traccar sent none). */
export interface Geofence {
  id: number;
  name: string;
  area: string;
}

/**
 * Trips are enabled only by boolean `true` or a string that trims and lowercases to "true". Anything else ("1", "yes",
 * false, absent, other types) is disabled. The attribute is only ever read.
 */
export function casTrips(user: { attributes?: unknown } | null | undefined): boolean {
  const attrs = user?.attributes;
  if (typeof attrs !== "object" || attrs === null) return false;
  const v = (attrs as Record<string, unknown>).casTrips;
  return v === true || (typeof v === "string" && v.trim().toLowerCase() === "true");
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
  visibleDevices(cookie: string, opts?: Fresh): Promise<{ id: number; name: string }[]>;
  /** Every geofence the user can see (GET /api/geofences?all=true), sorted by id. Traccar down -> UpstreamError. */
  visibleGeofences(cookie: string, opts?: Fresh): Promise<Geofence[]>;
  /** One geofence the user can see, null when they cannot. Traccar has no by-id filter, so this reads the user's list. */
  geofence(cookie: string, geofenceId: number, opts?: Fresh): Promise<Geofence | null>;
}

export interface UserTraccarDeps {
  fetch: typeof fetch;
  traccarUrl: string;
  timeoutMs?: number;
  /** Clock in ms, replaceable for tests. */
  now?: () => number;
  /** How long a resolved session and its device list are reused. Default 10 s. */
  cacheTtlMs?: number;
  /** Cache size bound; the oldest entry is evicted first. Default 500. */
  cacheMax?: number;
}

interface CacheEntry {
  session: UserSession;
  devices: { id: number; name: string }[] | null;
  geofences: Geofence[] | null;
  expires: number;
}

/**
 * The user's cookie is used ONLY for GET /api/session, GET /api/devices and GET /api/geofences. The wrapped fetch rejects any other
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

  async function devices(path: string, cookie: string): Promise<{ id: number; name: string }[] | null> {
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
    return (body as { id?: unknown; name?: unknown }[])
      .filter((d) => typeof d?.id === "number")
      .map((d) => ({ id: d.id as number, name: typeof d.name === "string" ? d.name : "" }))
      .sort((a, b) => a.id - b.id);
  }

  // Without `all`, Traccar lists only the devices LINKED to the user, even for administrators; with `all=true` an administrator
  // gets every device and anyone else gets the same permission-filtered list, so `all=true` is safe for every role and is what
  // lets an administrator see unlinked units. The `?id=` form always applies the permission filter and ignores `all`: never
  // used for visibility. A fresh read replaces the cached list.
  async function deviceList(cookie: string, opts?: Fresh): Promise<{ id: number; name: string }[]> {
    const hit = cached(cookie);
    if (hit?.devices && !opts?.fresh) return hit.devices;
    const list = (await devices("/api/devices?all=true", cookie)) ?? [];
    if (hit) hit.devices = list;
    return list;
  }

  // A fresh read replaces the cached list. Geofences share the session's TTL, like cas-wait.
  async function geofenceList(cookie: string, opts?: Fresh): Promise<Geofence[]> {
    const hit = cached(cookie);
    if (hit?.geofences && !opts?.fresh) return hit.geofences;
    const res = await get("/api/geofences?all=true", cookie);
    let list: Geofence[] = [];
    if (!(res.status === 401 || res.status === 403 || res.status === 404)) {
      if (!res.ok) throw new UpstreamError(`traccar answered ${res.status}`);
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        throw new UpstreamError("traccar returned an unreadable body");
      }
      if (!Array.isArray(body)) throw new UpstreamError("traccar returned an unexpected payload");
      list = (body as { id?: unknown; name?: unknown; area?: unknown }[])
        .filter((g) => typeof g?.id === "number")
        .map((g) => ({ id: g.id as number, name: typeof g.name === "string" ? g.name : "", area: typeof g.area === "string" ? g.area : "" }))
        .sort((a, b) => a.id - b.id);
    }
    if (hit) hit.geofences = list;
    return list;
  }

  return {
    async session(cookie, opts) {
      if (!cookie) return null;
      const hit = opts?.fresh ? null : cached(cookie);
      if (hit) return hit.session;
      const res = await get("/api/session", cookie);
      if (res.status === 401 || res.status === 403 || res.status === 404) {
        cache.delete(keyOf(cookie));
        return null;
      }
      if (!res.ok) throw new UpstreamError(`traccar answered ${res.status}`);
      const u = (await res.json().catch(() => null)) as (Partial<UserSession> & { attributes?: unknown }) | null;
      if (!u || typeof u.id !== "number") return null;
      const session: UserSession = {
        id: u.id,
        name: String(u.name ?? ""),
        administrator: u.administrator === true,
        readonly: u.readonly === true,
        deviceReadonly: u.deviceReadonly === true,
        casTrips: casTrips(u),
      };
      remember(cookie, session);
      return session;
    },

    async canSeeDevice(cookie, deviceId, opts) {
      return (await deviceList(cookie, opts)).some((d) => d.id === deviceId);
    },

    async visibleDevices(cookie, opts) {
      return deviceList(cookie, opts);
    },

    async visibleGeofences(cookie, opts) {
      return (await geofenceList(cookie, opts)).map((g) => ({ ...g }));
    },

    async geofence(cookie, geofenceId, opts) {
      const g = (await geofenceList(cookie, opts)).find((x) => x.id === geofenceId);
      return g ? { ...g } : null;
    },
  };
}
