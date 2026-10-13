import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Config } from "./config";
import { clientIp } from "./ip";
import type { LogFn } from "./log";
import { UpstreamError, type SessionResolver } from "./session";
import type { VisitStore } from "./store";
import { parseUserAgent, type UaBrand, type UaData } from "./ua";

const MAX_BODY_BYTES = 16 * 1024;

export interface AppDeps {
  config: Config;
  store: Pick<VisitStore, "record" | "list">;
  resolveSession: SessionResolver;
  log: LogFn;
  now?: () => Date;
}

const str = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const s = v.trim().slice(0, max);
  return s || null;
};

function brands(v: unknown): UaBrand[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v
    .slice(0, 12)
    .flatMap((b) => {
      const brand = str((b as UaBrand | null)?.brand, 64);
      return brand ? [{ brand, version: str((b as UaBrand).version, 32) ?? "" }] : [];
    });
}

/** The frontend payload is untrusted: keep only known fields, with bounded lengths. */
function sanitizeUaData(v: unknown): UaData | undefined {
  if (!v || typeof v !== "object") return undefined;
  const d = v as Record<string, unknown>;
  return {
    brands: brands(d.brands),
    mobile: typeof d.mobile === "boolean" ? d.mobile : undefined,
    platform: str(d.platform, 32) ?? undefined,
    platformVersion: str(d.platformVersion, 32) ?? undefined,
    model: str(d.model, 64) ?? undefined,
    fullVersionList: brands(d.fullVersionList),
  };
}

const firstHeader = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, "payload too large");
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "invalid json");
  }
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function parseDate(v: string | null): string | undefined | null {
  if (v === null || v === "") return undefined;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

export function createApp(deps: AppDeps): Server {
  const { config, store, resolveSession, log } = deps;
  const now = deps.now ?? (() => new Date());
  const publicOrigin = new URL(config.publicUrl).origin;
  /** Visits per user inside the window (in-process; the service runs as a single instance). */
  const recentVisits = new Map<number, number[]>();
  const throttled = (userId: number): boolean => {
    const t = now().getTime();
    const recent = (recentVisits.get(userId) ?? []).filter((x) => t - x < config.throttleWindowMs);
    if (recent.length >= config.throttleMax) {
      recentVisits.set(userId, recent);
      return true;
    }
    recentVisits.set(userId, [...recent, t]);
    return false;
  };

  return createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const path = url.pathname.replace(/\/+$/, "") || "/";
      const cookie = firstHeader(req.headers.cookie);

      if (req.method === "GET" && path === "/audit/health") return send(200, { status: "ok" });

      if (req.method === "POST" && path === "/audit/visit") {
        // CSRF: JSON-only (not sendable by a plain cross-site form) and same-origin
        const origin = firstHeader(req.headers.origin);
        if (origin !== undefined && origin !== publicOrigin) return send(403, { error: "forbidden origin" });
        if (!/^application\/json\s*(;|$)/i.test(firstHeader(req.headers["content-type"]) ?? "")) {
          return send(415, { error: "content-type must be application/json" });
        }

        const session = await resolveSession(cookie);
        if (!session) return send(401, { error: "unauthorized" });
        // Share viewers are not staff: nothing to audit
        if (session.temporary) {
          res.writeHead(204, { "cache-control": "no-store" });
          return void res.end();
        }
        if (throttled(session.id)) return send(429, { error: "too many requests" });

        const body = (await readJson(req)) as Record<string, unknown> | null;
        if (!body || typeof body !== "object") throw new HttpError(400, "invalid body");
        if (body.kind !== "login" && body.kind !== "open") throw new HttpError(400, "invalid kind");

        const userAgent = str(req.headers["user-agent"], 512) ?? "";
        const touch = typeof body.maxTouchPoints === "number" ? body.maxTouchPoints : 0;
        const parsed = parseUserAgent(userAgent, sanitizeUaData(body.uaData), { maxTouchPoints: touch });
        const stored = store.record(
          {
            ts: now().toISOString(),
            kind: body.kind,
            userId: session.id,
            email: session.email,
            name: session.name,
            ip: clientIp(req.headers, req.socket.remoteAddress),
            country: str(req.headers["cf-ipcountry"], 8),
            userAgent,
            ...parsed,
            standalone: body.standalone === true,
            screen: /^\d{1,5}x\d{1,5}$/.test(String(body.screen)) ? String(body.screen) : null,
            language: str(body.language, 32),
            timezone: str(body.timezone, 64),
          },
          config.dedupeMinutes * 60_000,
        );
        return send(202, { stored });
      }

      if (req.method === "GET" && path === "/audit/visits") {
        const session = await resolveSession(cookie);
        if (!session) return send(401, { error: "unauthorized" });
        if (!session.administrator) return send(403, { error: "forbidden" });

        const from = parseDate(url.searchParams.get("from"));
        const to = parseDate(url.searchParams.get("to"));
        if (from === null || to === null) throw new HttpError(400, "invalid date");
        const rawUser = url.searchParams.get("userId");
        const userId = rawUser ? Number(rawUser) : undefined;
        if (userId !== undefined && !Number.isInteger(userId)) throw new HttpError(400, "invalid userId");

        return send(200, store.list({ from, to, userId, limit: config.maxRows }));
      }

      send(404, { error: "not found" });
    } catch (err) {
      if (err instanceof HttpError) return send(err.status, { error: err.message });
      if (err instanceof UpstreamError) {
        log("warn", "traccar_unavailable", { error: err.message });
        return send(502, { error: "auth backend unavailable" });
      }
      log("error", "unhandled", { error: err instanceof Error ? err.name : "unknown" });
      send(500, { error: "internal error" });
    }
  });
}
