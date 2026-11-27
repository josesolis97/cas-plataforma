import { getOnly } from "./traccar";
import type { PositionInput } from "./tripsnapshot";

/** Ids per `positions?id=` request: keeps the URL far below typical request-line limits (cas-wait method). */
const CHUNK = 50;
const DEFAULT_TIMEOUT_MS = 15_000;
const INVALID_TOKEN = /[^\x21-\x7e]/;

export type AlertReaderErrorKind = "transient" | "auth" | "protocol" | "aborted";

/**
 * Failure talking to Traccar. The message never carries the token, a query string or a response body; `path` is the
 * route without its query.
 */
export class AlertReaderError extends Error {
  constructor(
    readonly kind: AlertReaderErrorKind,
    message: string,
    readonly path: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "AlertReaderError";
  }
}

export interface AlertDevice {
  id: number;
  name: string;
  /** Latest position id, null when the device never reported. */
  positionId: number | null;
  /** Raw `alertEmails` device attribute (comma-separated), null when absent or not a string. */
  alertEmails: string | null;
}

export interface AlertPosition {
  id: number;
  deviceId: number;
  /** Epoch ms. */
  fixTime: number;
  /** Epoch ms, null when Traccar did not report one. */
  serverTime: number | null;
  attributes: Record<string, unknown>;
}

/**
 * Read-only view of Traccar with the technical bearer token. It issues GET /api/devices and GET /api/positions only,
 * through the GET-only wrapper (enforced by test/nowrites.test.ts).
 */
export interface AlertReader {
  /** Every device (GET /api/devices?all=true). */
  listDevices(): Promise<AlertDevice[]>;
  /** Positions by id, in chunks of 50 (GET /api/positions?id=). */
  positions(ids: number[]): Promise<AlertPosition[]>;
  /** A device's positions between two ISO instants (GET /api/positions?deviceId&from&to), ready for the stop fold. */
  positionsRange(deviceId: number, from: string, to: string): Promise<PositionInput[]>;
}

export interface AlertReaderDeps {
  fetch: typeof fetch;
  traccarUrl: string;
  /** Bearer token of the technical Traccar user. */
  token: string;
  timeoutMs?: number;
  /** Optional caller signal (e.g. shutdown); combined with the timeout. */
  signal?: AbortSignal;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function parseTime(v: unknown): number | null {
  if (typeof v !== "string") return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
}

function statusKind(status: number): AlertReaderErrorKind {
  if (status === 401 || status === 403) return "auth";
  if (status >= 500 || status === 408 || status === 429) return "transient";
  return "protocol";
}

function toPosition(raw: unknown): AlertPosition | null {
  if (!isRecord(raw)) return null;
  const id = num(raw.id);
  const deviceId = num(raw.deviceId);
  const fixTime = parseTime(raw.fixTime);
  if (id === null || deviceId === null || fixTime === null) return null;
  return { id, deviceId, fixTime, serverTime: parseTime(raw.serverTime), attributes: isRecord(raw.attributes) ? raw.attributes : {} };
}

export function createAlertReader(deps: AlertReaderDeps): AlertReader {
  // The message must not echo the rejected value: it may be a secret with a stray character.
  if (!deps.token || INVALID_TOKEN.test(deps.token)) {
    throw new Error("Traccar token must be non-empty and contain only visible ASCII characters");
  }
  const send = getOnly(deps.fetch);
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function get(path: string, params: [string, string][]): Promise<unknown[]> {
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
    } catch {
      if (deps.signal?.aborted) throw new AlertReaderError("aborted", `Traccar ${path} aborted by caller`, path);
      throw new AlertReaderError("transient", `Traccar ${path} request failed`, path);
    }
    if (!res.ok) throw new AlertReaderError(statusKind(res.status), `Traccar ${path} answered ${res.status}`, path, res.status);
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      if (deps.signal?.aborted) throw new AlertReaderError("aborted", `Traccar ${path} aborted by caller`, path, res.status);
      throw new AlertReaderError("protocol", `Traccar ${path} returned an unreadable body`, path, res.status);
    }
    if (!Array.isArray(body)) throw new AlertReaderError("protocol", `Traccar ${path} returned an unexpected payload`, path, res.status);
    return body;
  }

  return {
    async listDevices() {
      const out: AlertDevice[] = [];
      for (const d of await get("/api/devices", [["all", "true"]])) {
        if (!isRecord(d) || num(d.id) === null) continue;
        // Traccar reports positionId 0 (not null) for a device with no position yet; asking for position 0 is a 400.
        const positionId = num(d.positionId);
        const emails = isRecord(d.attributes) ? d.attributes.alertEmails : undefined;
        out.push({
          id: d.id as number,
          name: typeof d.name === "string" ? d.name : "",
          positionId: positionId !== null && positionId > 0 ? positionId : null,
          alertEmails: typeof emails === "string" ? emails : null,
        });
      }
      return out;
    },

    async positions(wanted) {
      const out: AlertPosition[] = [];
      for (let i = 0; i < wanted.length; i += CHUNK) {
        const params: [string, string][] = wanted.slice(i, i + CHUNK).map((id) => ["id", String(id)]);
        for (const raw of await get("/api/positions", params)) {
          const p = toPosition(raw);
          if (p) out.push(p);
        }
      }
      return out;
    },

    async positionsRange(deviceId, from, to) {
      const raw = await get("/api/positions", [["deviceId", String(deviceId)], ["from", from], ["to", to]]);
      return raw.filter((p): p is PositionInput => isRecord(p) && typeof p.id === "number" && typeof p.fixTime === "string");
    },
  };
}
