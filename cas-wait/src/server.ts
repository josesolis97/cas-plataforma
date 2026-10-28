import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Detector } from "./detector";
import { log as defaultLog, type LogFn } from "./log";
import { UpstreamError, type UserSession, type UserTraccar } from "./session";
import type { WaitStore } from "./store";

export const PREFIX = "/wait-api";
const MAX_BODY_BYTES = 8 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;
const HEADERS_TIMEOUT_MS = 15_000;

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

type Send = (status: number, body: unknown) => void;

export interface RouteContext {
  req: IncomingMessage;
  url: URL;
  match: RegExpExecArray;
  session: UserSession;
  cookie: string;
  /** Whether this request is a write (fresh session and visibility were used). */
  write: boolean;
  /** The validated id of `route.target`, null when the route has none. */
  targetId: number | null;
  now: Date;
  send: Send;
  /** Reads the (small, JSON) request body. Only call it from a handler: the access checks have already passed. */
  readJson(): Promise<unknown>;
}

/**
 * A route declares its access rules; the server applies them in a fixed order (see `route`). Handlers only run once
 * every check passed.
 */
export interface Route {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Matched against the path after `/wait-api`. */
  pattern: RegExp;
  /** Exempt from the readonly 403 (personal preferences). CSRF and the session still apply. */
  optIn?: boolean;
  /** Only Traccar administrators. Checked before visibility so a non-admin learns nothing about the target. */
  adminOnly?: boolean;
  /** The id in capture group `group` must be a visible device/geofence of the caller, else 404. */
  target?: { kind: "device" | "geofence"; group: number };
  handler(ctx: RouteContext): Promise<void>;
}

export interface AppDeps {
  store: WaitStore;
  /** Calls made with the USER's cookie (session and visibility). */
  user: UserTraccar;
  /** Only its status is read, for /health. */
  detector: Pick<Detector, "status">;
  /** Feature routes. The skeleton ships none. */
  routes?: Route[];
  /** Public site URL; browsers must send an Origin/Referer that matches it on writes. */
  publicUrl: string;
  /** IANA zone that defines a "day". */
  tz: string;
  now?: () => Date;
  log?: LogFn;
  timeouts?: { requestMs?: number };
}

const firstHeader = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

/**
 * Reads a small JSON body. Past the limit it stops buffering, keeps discarding the rest (bounded by the server's
 * requestTimeout) so the 413 can still be delivered, and fails.
 */
function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        if (!tooLarge) reject(new HttpError(413, "body_too_large"));
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on("error", reject);
    req.on("end", () => {
      if (tooLarge) return;
      if (size === 0) return resolve(undefined);
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new HttpError(400, "invalid_body"));
      }
    });
  });
}

/** Strictly a positive safe integer in plain decimal: "01", "1e3", "1.5" and "-1" are refused. */
export function parseId(raw: string): number {
  const n = Number(raw);
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(n)) throw new HttpError(400, "invalid_id");
  return n;
}

export function createApp(deps: AppDeps): Server {
  const { store, user, detector } = deps;
  const routes = deps.routes ?? [];
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? defaultLog;
  const requestMs = deps.timeouts?.requestMs ?? REQUEST_TIMEOUT_MS;
  const publicOrigin = new URL(deps.publicUrl).origin;
  const NOT_FOUND = new HttpError(404, "not_found");
  let degradedBefore = false;

  /** CSRF: writes must be same-origin by Origin, else Referer, and carry a JSON body type (forces a CORS preflight). */
  function assertSameOrigin(req: IncomingMessage, method: string): void {
    const origin = firstHeader(req.headers.origin);
    const referer = firstHeader(req.headers.referer);
    let from = origin;
    if (from === undefined && referer !== undefined) {
      try {
        from = new URL(referer).origin;
      } catch {
        from = "invalid";
      }
    }
    // Browsers always send Origin on POST/PUT/PATCH/DELETE fetches; a write with neither header is not a browser of ours.
    if (from === undefined || from !== publicOrigin) throw new HttpError(403, "forbidden_origin");
    if (method === "DELETE") return;
    if (!/^application\/json\s*(;|$)/i.test(firstHeader(req.headers["content-type"]) ?? "")) throw new HttpError(415, "content_type");
  }

  /**
   * Check order, mirroring cas-docs: unknown route 404 -> (writes) same-origin 403 + JSON content type 415 -> session 401
   * -> (writes) readonly 403 [opt-in routes exempt] -> admin_only 403 -> id 400 -> visibility 404 -> handler (body).
   */
  async function route(req: IncomingMessage, url: URL, path: string, send: Send): Promise<void> {
    const method = req.method ?? "GET";
    const rest = path.slice(PREFIX.length);
    let found: Route | undefined;
    let match: RegExpExecArray | null = null;
    for (const r of routes) {
      if (r.method !== method) continue;
      match = r.pattern.exec(rest);
      if (match) {
        found = r;
        break;
      }
    }
    if (!found || !match) return send(404, { error: "not_found" });

    const write = method !== "GET";
    if (write) assertSameOrigin(req, method);

    const cookie = firstHeader(req.headers.cookie);
    // Writes never trust the cache: a revoked session, a readonly flip or a lost device apply at once.
    const fresh = { fresh: write };
    const session = await user.session(cookie, fresh);
    if (!session || !cookie) return send(401, { error: "unauthorized" });
    // Read-only callers are refused before anything reveals whether the target exists or is visible.
    if (write && !found.optIn && session.readonly) return send(403, { error: "readonly" });
    if (found.adminOnly && !session.administrator) return send(403, { error: "admin_only" });

    let targetId: number | null = null;
    if (found.target) {
      targetId = parseId(match[found.target.group] ?? "");
      const visible =
        found.target.kind === "device" ? await user.canSeeDevice(cookie, targetId, fresh) : await user.canSeeGeofence(cookie, targetId, fresh);
      // Same answer for a missing target and for one the caller cannot see, so ids cannot be probed.
      if (!visible) throw NOT_FOUND;
    }
    await found.handler({ req, url, match, session, cookie, write, targetId, now: now(), send, readJson: () => readJson(req) });
  }

  const server = createServer(async (req, res: ServerResponse) => {
    const send: Send = (status, body) => {
      if (status === 204) {
        res.writeHead(204, { "cache-control": "no-store" });
        return res.end();
      }
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    const timer = setTimeout(() => {
      if (!req.complete) req.destroy();
    }, requestMs);
    timer.unref();
    res.once("close", () => clearTimeout(timer));
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const path = url.pathname.replace(/\/+$/, "") || "/";
      // Exact path only: a trailing slash is not health, so a proxy rule matching "/health" cannot be bypassed.
      if (req.method === "GET" && url.pathname === `${PREFIX}/health`) {
        try {
          store.ping();
        } catch {
          return send(503, { status: "degraded", db: "error" });
        }
        const d = detector.status();
        // A detector that is off because the token is not configured yet is healthy by design.
        const degraded = d.enabled ? d.degraded : null;
        if (degraded && !degradedBefore) {
          log("error", "wait.detector.stalled", { reason: degraded, lastSuccessAt: d.lastSuccessAt, lastErrorKind: d.lastErrorKind, consecutiveFailures: d.consecutiveFailures });
        }
        degradedBefore = degraded !== null;
        const view = d.enabled
          ? { enabled: true, lastSuccessAt: d.lastSuccessAt, lastErrorKind: d.lastErrorKind, consecutiveFailures: d.consecutiveFailures }
          : { enabled: false, reason: d.reason };
        if (degraded) return send(503, { status: "degraded", db: "ok", detector: { ...view, degraded } });
        return send(200, { status: "ok", db: "ok", detector: view });
      }
      if (!path.startsWith(`${PREFIX}/`)) return send(404, { error: "not_found" });
      await route(req, url, path, send);
    } catch (err) {
      if (res.headersSent) {
        log("error", "wait.request.failed", { error: err });
        return void res.destroy();
      }
      if (err instanceof HttpError) {
        // The unread rest of an oversized body is being discarded; do not reuse the connection afterwards.
        if (err.status === 413) res.setHeader("connection", "close");
        return send(err.status, { error: err.code });
      }
      if (err instanceof UpstreamError) return send(503, { error: "traccar_unavailable" });
      log("error", "wait.request.failed", { error: err });
      send(500, { error: "internal" });
    }
  });
  server.requestTimeout = requestMs;
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  return server;
}
