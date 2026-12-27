import { parseIdleMinutes, type GroupInfo, type RoutePoint } from "./idle";
import { abortableSleep } from "./sleep";

const DEFAULT_TIMEOUT_MS = 15_000;
/**
 * Device ids per summary request. Each id becomes a `deviceId=` query parameter, so this keeps the URL far below
 * typical 8 KB request-line limits of proxies and Traccar's embedded server, even for large fleets.
 */
const CHUNK = 50;
const DEFAULT_CHUNK_GAP_MS = 250;
/** How long a device's `report.ignoreOdometer` flag is reused before Traccar is asked again. */
const DEFAULT_IGNORE_ODOMETER_TTL_MS = 5 * 60_000;

export type TraccarErrorKind = "transient" | "auth" | "protocol" | "access_denied" | "aborted";

/**
 * Failure talking to Traccar. `transient` is worth retrying, `auth` needs a new token, `protocol` is a bug or API
 * change, `access_denied` means the token is valid but the device is not shared with the technical user (Traccar
 * answers 400 SecurityException), `aborted` means the caller cancelled (e.g. shutdown) and nothing should be retried or alarmed.
 */
export class TraccarError extends Error {
  constructor(
    readonly kind: TraccarErrorKind,
    message: string,
    readonly path: string,
    readonly status?: number,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = "TraccarError";
  }
}

/** Runtime guard behind the static no-writes test: the wrapped fetch rejects anything but GET. */
export function getOnly(inner: typeof fetch): typeof fetch {
  return ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method !== "GET") throw new Error(`cas-odometer only issues GET requests to Traccar, refused ${method}`);
    return inner(input, init);
  }) as typeof fetch;
}

export interface TraccarReaderDeps {
  fetch: typeof fetch;
  traccarUrl: string;
  /** Bearer token of the read-only technical Traccar user. */
  token: string;
  /** Per-request timeout. */
  timeoutMs?: number;
  /** Optional caller signal (e.g. shutdown); combined with the timeout. */
  signal?: AbortSignal;
  /** Pause between the chunks of one summary call, to spread the load on Traccar. Default 250 ms. */
  chunkGapMs?: number;
  /** Replaceable for tests; the default wakes up early when `signal` aborts. */
  sleep?: (ms: number) => Promise<void>;
  /** Clock for the `report.ignoreOdometer` cache; replaceable for tests. Default `Date.now`. */
  now?: () => number;
  /** How long a device's `report.ignoreOdometer` flag is cached. Default 5 min. */
  ignoreOdometerTtlMs?: number;
}

export interface DaySummary {
  km: number;
  /** `summary` = reported by Traccar, `missing` = Traccar returned nothing for this device. */
  source: "summary" | "missing";
}

export interface LatestPosition {
  km: number;
  /**
   * `device` = hardware odometer, `gps` = Traccar's accumulated totalDistance. `gps` is also used when the device has
   * the Traccar attribute `report.ignoreOdometer` set (its odometer is not trustworthy).
   */
  source: "device" | "gps";
  positionId: number;
  /** Fix time of the position (ISO), or null when Traccar did not report a valid one. */
  positionAt?: string | null;
}

/**
 * Read-only view of Traccar. cas-odometer never writes to Traccar: this module issues GET requests only and
 * deliberately exposes no method that could write (enforced by test/nowrites.test.ts).
 */
export interface TraccarReader {
  /** Ids of the devices the technical user can see. */
  listDevices(): Promise<number[]>;
  /** Distance in km per device for the instant range `[from, to)`. Devices without data are absent. */
  summary(deviceIds: number[], from: Date, to: Date): Promise<Map<number, number>>;
  /** Like `summary`, but with an entry for EVERY requested id; absent devices are `{ km: 0, source: "missing" }`. */
  summaryFor(deviceIds: number[], from: Date, to: Date): Promise<Map<number, DaySummary>>;
  /**
   * Odometer reading of the latest position, or null when the device has none. Honors the device attribute
   * `report.ignoreOdometer` (device level only, not group or server). If that attribute cannot be read the call fails
   * with the usual TraccarError instead of guessing a source.
   */
  latestPosition(deviceId: number): Promise<LatestPosition | null>;
  /** Dispositivos visibles con su grupo (null = sin grupo) */
  devicesWithGroup(): Promise<{ id: number; groupId: number | null }[]>;
  /**
   * Grupos visibles con los minutos del control de ralentí. Pide `all=true` (un administrador sin grupos vinculados
   * ve todos) y, si Traccar no lo permite al usuario, cae a la lista de grupos vinculados.
   */
  groups(): Promise<GroupInfo[]>;
  /** Posiciones del dispositivo en `[from, to)` (informe de recorrido), con lo mínimo para detectar ralentí */
  route(deviceId: number, from: Date, to: Date): Promise<RoutePoint[]>;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

// Mirrors how the flag is stored: a boolean `true`, or the string "true" when set from Traccar's UI.
const isTrue = (v: unknown): boolean => v === true || v === "true";

const INVALID_TOKEN = /[\s\u0000-\u001f\u007f]/;

function isAbort(err: unknown): boolean {
  return err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError");
}

// Every 4xx other than 401/403 (auth) and 408/429 (retryable) is deliberately "protocol": the request itself is wrong
// or the API changed, so retrying cannot help.
function statusKind(status: number): TraccarErrorKind {
  if (status === 401 || status === 403) return "auth";
  if (status >= 500 || status === 408 || status === 429) return "transient";
  return "protocol";
}

export function createTraccarReader(deps: TraccarReaderDeps): TraccarReader {
  if (!deps.token || INVALID_TOKEN.test(deps.token)) {
    throw new Error("Traccar token must be non-empty and contain no whitespace or control characters");
  }
  const send = getOnly(deps.fetch);
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const chunkGapMs = deps.chunkGapMs ?? DEFAULT_CHUNK_GAP_MS;
  const sleep = deps.sleep ?? ((ms: number) => abortableSleep(ms, deps.signal));
  const now = deps.now ?? Date.now;
  const ignoreOdometerTtlMs = deps.ignoreOdometerTtlMs ?? DEFAULT_IGNORE_ODOMETER_TTL_MS;
  const ignoreOdometerCache = new Map<number, { value: boolean; expiresAt: number }>();

  const inflight = new Map<number, Promise<boolean>>();

  async function readIgnoreOdometer(deviceId: number): Promise<boolean> {
    const path = "/api/devices";
    const list = (await get(path, [["id", String(deviceId)]])) as Record<string, unknown>[];
    const device = list.find((d) => num(d?.id) === deviceId);
    // Not listed is an error, not "false": caching a guessed flag could flip the meter source back to the bad odometer.
    if (!device) throw new TraccarError("protocol", `Traccar ${path} did not list device ${deviceId}`, path);
    const attrs = (device.attributes ?? {}) as Record<string, unknown>;
    return isTrue(attrs["report.ignoreOdometer"]);
  }

  /**
   * Cached for the TTL; concurrent reads of one device share a single request. When a refresh fails, the last known
   * value (even expired) keeps being served and the failure is not cached, so the next read retries. Without any prior
   * value the TraccarError propagates (no source is guessed). A caller abort always propagates.
   */
  function ignoresOdometer(deviceId: number): Promise<boolean> {
    const hit = ignoreOdometerCache.get(deviceId);
    if (hit && hit.expiresAt > now()) return Promise.resolve(hit.value);
    const pending = inflight.get(deviceId);
    if (pending) return pending;
    const p = readIgnoreOdometer(deviceId)
      .then((value) => {
        ignoreOdometerCache.set(deviceId, { value, expiresAt: now() + ignoreOdometerTtlMs });
        return value;
      })
      .catch((err: unknown) => {
        if (hit && !(err instanceof TraccarError && err.kind === "aborted")) return hit.value;
        throw err;
      })
      .finally(() => inflight.delete(deviceId));
    inflight.set(deviceId, p);
    return p;
  }

  async function get(path: string, params: [string, string][] = []): Promise<unknown[]> {
    const qs = new URLSearchParams(params).toString();
    const timeout = AbortSignal.timeout(timeoutMs);
    let res: Response;
    try {
      res = await send(`${deps.traccarUrl}${path}${qs ? `?${qs}` : ""}`, {
        method: "GET",
        headers: { authorization: `Bearer ${deps.token}`, accept: "application/json" },
        redirect: "error",
        signal: deps.signal ? AbortSignal.any([timeout, deps.signal]) : timeout,
      });
    } catch (err) {
      if (deps.signal?.aborted) throw new TraccarError("aborted", `Traccar ${path} aborted by caller`, path, undefined, err);
      const redirect = err instanceof Error && /redirect/i.test(`${err.message} ${String((err.cause as Error | undefined)?.message)}`);
      if (redirect) throw new TraccarError("protocol", `Traccar ${path} redirected`, path, undefined, err);
      const kind = isAbort(err) || err instanceof TypeError ? "transient" : "protocol";
      throw new TraccarError(kind, `Traccar ${path} request failed`, path, undefined, err);
    }
    if (!res.ok) {
      // Traccar reports a device the token cannot see as a plain-text 400, not a 403.
      let denied = false;
      if (res.status === 400) {
        try {
          denied = /SecurityException/.test(await res.text());
        } catch (err) {
          if (deps.signal?.aborted) throw new TraccarError("aborted", `Traccar ${path} aborted by caller`, path, res.status, err);
          if (isAbort(err)) throw new TraccarError("transient", `Traccar ${path} timed out reading the error body`, path, res.status, err);
          // Any other unreadable body just means we cannot tell it is a denial: it stays a plain 400.
        }
      }
      throw new TraccarError(denied ? "access_denied" : statusKind(res.status), `Traccar ${path} answered ${res.status}`, path, res.status);
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch (err) {
      if (deps.signal?.aborted) throw new TraccarError("aborted", `Traccar ${path} aborted by caller`, path, res.status, err);
      const kind = isAbort(err) ? "transient" : "protocol";
      throw new TraccarError(kind, `Traccar ${path} returned an unreadable body`, path, res.status, err);
    }
    if (!Array.isArray(body)) throw new TraccarError("protocol", `Traccar ${path} returned an unexpected payload`, path, res.status);
    return body;
  }

  return {
    async listDevices() {
      const list = await get("/api/devices");
      return (list as Record<string, unknown>[]).map((d) => num(d?.id)).filter((id): id is number => id !== null);
    },

    async summary(deviceIds, from, to) {
      const out = new Map<number, number>();
      for (let i = 0; i < deviceIds.length; i += CHUNK) {
        if (i > 0) {
          await sleep(chunkGapMs);
          if (deps.signal?.aborted) throw new TraccarError("aborted", "Traccar summary aborted by caller", "/api/reports/summary");
        }
        const params: [string, string][] = deviceIds.slice(i, i + CHUNK).map((id) => ["deviceId", String(id)]);
        params.push(["from", from.toISOString()], ["to", to.toISOString()], ["daily", "false"]);
        for (const row of (await get("/api/reports/summary", params)) as Record<string, unknown>[]) {
          const id = num(row?.deviceId);
          const meters = num(row?.distance);
          if (id !== null && meters !== null) out.set(id, meters / 1000);
        }
      }
      return out;
    },

    async summaryFor(deviceIds, from, to) {
      const found = await this.summary(deviceIds, from, to);
      const out = new Map<number, DaySummary>();
      for (const id of deviceIds) {
        const km = found.get(id);
        out.set(id, km === undefined ? { km: 0, source: "missing" } : { km, source: "summary" });
      }
      return out;
    },

    async devicesWithGroup() {
      const list = (await get("/api/devices")) as Record<string, unknown>[];
      return list
        .map((d) => ({ id: num(d?.id), groupId: num(d?.groupId) }))
        .filter((d): d is { id: number; groupId: number | null } => d.id !== null)
        .map((d) => ({ id: d.id, groupId: d.groupId && d.groupId > 0 ? d.groupId : null }));
    },

    async groups() {
      let list: Record<string, unknown>[];
      try {
        list = (await get("/api/groups", [["all", "true"]])) as Record<string, unknown>[];
      } catch (err) {
        // Un usuario que no es administrador ni gerente recibe 400 con all=true: se usan sus grupos vinculados
        if (!(err instanceof TraccarError) || (err.kind !== "access_denied" && err.kind !== "protocol")) throw err;
        list = (await get("/api/groups")) as Record<string, unknown>[];
      }
      return list
        .map((g) => {
          const id = num(g?.id);
          const parent = num(g?.groupId);
          const attrs = (g?.attributes ?? {}) as Record<string, unknown>;
          return id === null ? null : { id, parentId: parent && parent > 0 ? parent : null, idleMinutes: parseIdleMinutes(attrs.ralentiMinutos) };
        })
        .filter((g): g is GroupInfo => g !== null);
    },

    async route(deviceId, from, to) {
      const list = (await get("/api/reports/route", [
        ["deviceId", String(deviceId)],
        ["from", from.toISOString()],
        ["to", to.toISOString()],
      ])) as Record<string, unknown>[];
      const out: RoutePoint[] = [];
      for (const p of list) {
        const t = typeof p?.fixTime === "string" ? Date.parse(p.fixTime) : NaN;
        const knots = num(p?.speed);
        const lat = num(p?.latitude);
        const lng = num(p?.longitude);
        if (!Number.isFinite(t) || knots === null || lat === null || lng === null) continue;
        const ign = ((p?.attributes ?? {}) as Record<string, unknown>).ignition;
        out.push({ t, kmh: knots * 1.852, ignition: typeof ign === "boolean" ? ign : null, lat, lng });
      }
      return out;
    },

    async latestPosition(deviceId) {
      const list = (await get("/api/positions", [["deviceId", String(deviceId)]])) as Record<string, unknown>[];
      const p = list[list.length - 1];
      const id = num(p?.id);
      if (id === null) return null;
      const attrs = (p?.attributes ?? {}) as Record<string, unknown>;
      // The device is only read when there is an odometer to distrust.
      const reported = num(attrs.odometer);
      const odometer = reported !== null && (await ignoresOdometer(deviceId)) ? null : reported;
      const meters = odometer ?? num(attrs.totalDistance);
      if (meters === null) return null;
      const fix = typeof p?.fixTime === "string" ? new Date(p.fixTime) : null;
      const positionAt = fix && !Number.isNaN(fix.getTime()) ? fix.toISOString() : null;
      return { km: meters / 1000, source: odometer !== null ? "device" : "gps", positionId: id, positionAt };
    },
  };
}
