import { abortableSleep } from "./sleep";

const DEFAULT_TIMEOUT_MS = 15_000;
/** Ids per `positions?id=` request: keeps the URL far below typical 8 KB request-line limits. */
const CHUNK = 50;
const DEFAULT_CHUNK_GAP_MS = 250;

export type TraccarErrorKind = "transient" | "auth" | "protocol" | "aborted";

/**
 * Failure talking to Traccar. `transient` is worth retrying, `auth` needs a new token, `protocol` is a bug or API
 * change, `aborted` means the caller cancelled (e.g. shutdown). The message never carries the token, a query string
 * or a response body; `path` is the route without its query.
 */
export class TraccarError extends Error {
  constructor(
    readonly kind: TraccarErrorKind,
    message: string,
    readonly path: string,
    readonly status?: number,
    /** Short machine code of the network failure (e.g. ECONNREFUSED), safe to log. */
    readonly code?: string,
  ) {
    super(message);
    this.name = "TraccarError";
  }
}

/** Runtime guard behind the static no-writes test: the wrapped fetch rejects anything but GET. */
export function getOnly(inner: typeof fetch): typeof fetch {
  return ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    // fetch lets init.method override the Request's own method, so mirror that precedence.
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    if (method !== "GET") throw new Error(`cas-wait only issues GET requests to Traccar, refused ${method}`);
    return inner(input, init);
  }) as typeof fetch;
}

export interface DeviceInfo {
  id: number;
  name: string;
  /** Latest position id, null when the device never reported. */
  positionId: number | null;
}

export interface GeofenceInfo {
  id: number;
  name: string;
  /** WKT as Traccar stores it. */
  area: string;
}

export interface PositionInfo {
  id: number;
  deviceId: number;
  /** Epoch ms. */
  fixTime: number;
  /** Epoch ms, null when Traccar did not report one. */
  serverTime: number | null;
  valid: boolean;
  /** NaN when Traccar sent no usable coordinate (the position is then invalid). */
  lat: number;
  lon: number;
  attributes: Record<string, unknown>;
}

export interface UserInfo {
  id: number;
  attributes: Record<string, unknown>;
}

/**
 * Read-only view of Traccar with the service token. cas-wait never writes to Traccar: this module issues GET
 * requests only and deliberately exposes no method that could write (enforced by test/nowrites.test.ts).
 */
export interface TraccarReader {
  /** Every device (GET /api/devices?all=true). */
  listDevices(): Promise<DeviceInfo[]>;
  /** Every geofence (GET /api/geofences?all=true). */
  listGeofences(): Promise<GeofenceInfo[]>;
  /** Positions by id, in chunks of 50 (GET /api/positions?id=). */
  positions(ids: number[]): Promise<PositionInfo[]>;
  /** Position history of one device (GET /api/positions?deviceId&from&to). */
  replay(deviceId: number, from: Date, to: Date): Promise<PositionInfo[]>;
  users(): Promise<UserInfo[]>;
  /** Ids of the devices a user effectively sees. */
  devicesOfUser(userId: number): Promise<number[]>;
  /** Ids of the geofences a user effectively sees. */
  geofencesOfUser(userId: number): Promise<number[]>;
}

export interface TraccarReaderDeps {
  fetch: typeof fetch;
  traccarUrl: string;
  /** Bearer token of the technical Traccar user. */
  token: string;
  timeoutMs?: number;
  /** Optional caller signal (e.g. shutdown); combined with the timeout. */
  signal?: AbortSignal;
  /** Pause between the chunks of one positions call. Default 250 ms. */
  chunkGapMs?: number;
  /** Replaceable for tests; the default wakes up early when `signal` aborts. */
  sleep?: (ms: number) => Promise<void>;
}

const INVALID_TOKEN = /[\s\u0000-\u001f\u007f]/;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function isAbort(err: unknown): boolean {
  return err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError");
}

// Every 4xx other than 401/403 (auth) and 408/429 (retryable) is "protocol": retrying cannot help.
function statusKind(status: number): TraccarErrorKind {
  if (status === 401 || status === 403) return "auth";
  if (status >= 500 || status === 408 || status === 429) return "transient";
  return "protocol";
}

function causeCode(err: unknown): string | undefined {
  const code = (err as { cause?: { code?: unknown } } | null)?.cause?.code;
  return typeof code === "string" && /^[A-Z0-9_]{2,40}$/.test(code) ? code : undefined;
}

function parseTime(v: unknown): number | null {
  if (typeof v !== "string") return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
}

function toPosition(raw: unknown): PositionInfo | null {
  if (!isRecord(raw)) return null;
  const id = num(raw.id);
  const deviceId = num(raw.deviceId);
  const fixTime = parseTime(raw.fixTime);
  if (id === null || deviceId === null || fixTime === null) return null;
  const lat = num(raw.latitude);
  const lon = num(raw.longitude);
  return {
    id,
    deviceId,
    fixTime,
    serverTime: parseTime(raw.serverTime),
    valid: raw.valid === true && lat !== null && lon !== null,
    lat: lat ?? NaN,
    lon: lon ?? NaN,
    attributes: isRecord(raw.attributes) ? raw.attributes : {},
  };
}

export function createTraccarReader(deps: TraccarReaderDeps): TraccarReader {
  // The message must not echo the rejected value: it may be a secret with a stray character.
  if (!deps.token || INVALID_TOKEN.test(deps.token)) {
    throw new Error("Traccar token must be non-empty and contain no whitespace or control characters");
  }
  const send = getOnly(deps.fetch);
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const chunkGapMs = deps.chunkGapMs ?? DEFAULT_CHUNK_GAP_MS;
  const sleep = deps.sleep ?? ((ms: number) => abortableSleep(ms, deps.signal));

  async function get(path: string, params: [string, string][] = []): Promise<unknown[]> {
    const qs = new URLSearchParams(params).toString();
    const timeout = AbortSignal.timeout(timeoutMs);
    let res: Response;
    try {
      res = await send(`${deps.traccarUrl}${path}${qs ? `?${qs}` : ""}`, {
        method: "GET",
        // The token travels only here, never in the URL.
        headers: { authorization: `Bearer ${deps.token}`, accept: "application/json" },
        redirect: "error",
        signal: deps.signal ? AbortSignal.any([timeout, deps.signal]) : timeout,
      });
    } catch (err) {
      if (deps.signal?.aborted) throw new TraccarError("aborted", `Traccar ${path} aborted by caller`, path);
      const redirect = err instanceof Error && /redirect/i.test(`${err.message} ${String((err.cause as Error | undefined)?.message)}`);
      if (redirect) throw new TraccarError("protocol", `Traccar ${path} redirected`, path);
      const kind = isAbort(err) || err instanceof TypeError ? "transient" : "protocol";
      throw new TraccarError(kind, `Traccar ${path} request failed`, path, undefined, causeCode(err));
    }
    if (!res.ok) throw new TraccarError(statusKind(res.status), `Traccar ${path} answered ${res.status}`, path, res.status);
    let body: unknown;
    try {
      body = await res.json();
    } catch (err) {
      if (deps.signal?.aborted) throw new TraccarError("aborted", `Traccar ${path} aborted by caller`, path, res.status);
      const kind = isAbort(err) ? "transient" : "protocol";
      throw new TraccarError(kind, `Traccar ${path} returned an unreadable body`, path, res.status);
    }
    if (!Array.isArray(body)) throw new TraccarError("protocol", `Traccar ${path} returned an unexpected payload`, path, res.status);
    return body;
  }

  const ids = (list: unknown[]): number[] => list.map((d) => num(isRecord(d) ? d.id : null)).filter((id): id is number => id !== null);

  return {
    async listDevices() {
      const out: DeviceInfo[] = [];
      for (const d of await get("/api/devices", [["all", "true"]])) {
        if (!isRecord(d) || num(d.id) === null) continue;
        out.push({ id: d.id as number, name: typeof d.name === "string" ? d.name : "", positionId: num(d.positionId) });
      }
      return out;
    },

    async listGeofences() {
      const out: GeofenceInfo[] = [];
      for (const g of await get("/api/geofences", [["all", "true"]])) {
        if (!isRecord(g) || num(g.id) === null || typeof g.area !== "string") continue;
        out.push({ id: g.id as number, name: typeof g.name === "string" ? g.name : "", area: g.area });
      }
      return out;
    },

    async positions(wanted) {
      const out: PositionInfo[] = [];
      for (let i = 0; i < wanted.length; i += CHUNK) {
        if (i > 0) {
          await sleep(chunkGapMs);
          if (deps.signal?.aborted) throw new TraccarError("aborted", "Traccar positions aborted by caller", "/api/positions");
        }
        const params: [string, string][] = wanted.slice(i, i + CHUNK).map((id) => ["id", String(id)]);
        for (const raw of await get("/api/positions", params)) {
          const p = toPosition(raw);
          if (p) out.push(p);
        }
      }
      return out;
    },

    async replay(deviceId, from, to) {
      const list = await get("/api/positions", [
        ["deviceId", String(deviceId)],
        ["from", from.toISOString()],
        ["to", to.toISOString()],
      ]);
      return list.map(toPosition).filter((p): p is PositionInfo => p !== null);
    },

    async users() {
      const out: UserInfo[] = [];
      for (const u of await get("/api/users")) {
        if (!isRecord(u) || num(u.id) === null) continue;
        out.push({ id: u.id as number, attributes: isRecord(u.attributes) ? u.attributes : {} });
      }
      return out;
    },

    async devicesOfUser(userId) {
      return ids(await get("/api/devices", [["userId", String(userId)], ["excludeAttributes", "true"]]));
    },

    async geofencesOfUser(userId) {
      return ids(await get("/api/geofences", [["userId", String(userId)]]));
    },
  };
}
