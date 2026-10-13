import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Config } from "./config";
import type { LogFn } from "./log";
import { UpstreamError, type SessionResolver } from "./session";
import { createShare, HttpError, shareUrl, tempUserEmail, type ShareRequest, type ShareView } from "./share";
import type { Share, ShareStore } from "./store";
import { ForbiddenError, type TraccarClient } from "./traccar";

const MAX_BODY_BYTES = 4 * 1024;
const THROTTLE_MAX = 10;
const THROTTLE_WINDOW_MS = 60_000;

export interface AppDeps {
  config: Config;
  store: ShareStore;
  traccar: TraccarClient;
  resolveSession: SessionResolver;
  log: LogFn;
  now?: () => Date;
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

export function createApp(deps: AppDeps): Server {
  const { config, store, traccar, resolveSession, log } = deps;
  const now = deps.now ?? (() => new Date());
  const view = (s: Share): ShareView => ({
    id: s.id,
    kind: s.kind,
    objectId: s.objectId,
    objectName: s.objectName,
    url: shareUrl(config, s.token),
    expiresAt: s.expiresAt,
    createdAt: s.createdAt,
  });
  const publicOrigin = new URL(config.publicUrl).origin;
  /** Share creations per user inside the window (in-process; the service runs as a single instance). */
  const creations = new Map<number, number[]>();
  const throttled = (userId: number): boolean => {
    const t = now().getTime();
    const recent = (creations.get(userId) ?? []).filter((x) => t - x < THROTTLE_WINDOW_MS);
    if (recent.length >= THROTTLE_MAX) {
      creations.set(userId, recent);
      return true;
    }
    creations.set(userId, [...recent, t]);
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

      if (req.method === "GET" && path === "/share-api/health") return send(200, { status: "ok" });

      if (path !== "/share-api" && !path.startsWith("/share-api/")) return send(404, { error: "not found" });

      // CSRF: state-changing calls must be JSON (not sendable by a plain cross-site form) and same-origin
      if (req.method === "POST" || req.method === "DELETE") {
        const origin = firstHeader(req.headers.origin);
        if (origin !== undefined && origin !== publicOrigin) return send(403, { error: "forbidden origin" });
        if (!/^application\/json\s*(;|$)/i.test(firstHeader(req.headers["content-type"]) ?? "")) {
          return send(415, { error: "content-type must be application/json" });
        }
      }

      const session = await resolveSession(cookie);
      if (!session || !cookie) return send(401, { error: "unauthorized" });

      if (req.method === "POST" && path === "/share-api") {
        const body = (await readJson(req)) as ShareRequest | null;
        if (!body || typeof body !== "object") throw new HttpError(400, "invalid body");
        if (throttled(session.id)) return send(429, { error: "too many requests" });
        const created = await createShare({ config, store, traccar, log, now }, session, cookie, body);
        log("info", "share_created", { userId: session.id, expiresAt: created.expiresAt });
        return send(201, created);
      }

      if (req.method === "GET" && path === "/share-api/mine") {
        const views: ShareView[] = store.listActive(session.id, now().toISOString()).map(view);
        return send(200, views);
      }

      if (req.method === "GET" && path === "/share-api/all") {
        if (!session.administrator) return send(403, { error: "forbidden" });
        return send(200, store.listAllActive(now().toISOString()).map((s) => ({ ...view(s), ownerName: s.ownerName, ownerEmail: s.ownerEmail })));
      }

      // Normal users cannot revoke: only an administrator can, by deleting the share's temporary Traccar user.
      const del = /^\/share-api\/([A-Za-z0-9_-]{1,64})$/.exec(path);
      if (req.method === "DELETE" && del) {
        if (!session.administrator) return send(403, { error: "forbidden" });
        const share = store.get(del[1]!);
        if (!share) return send(404, { error: "not found" });
        const email = tempUserEmail(share.ownerEmail, share.kind, share.objectId, share.uniqueId);
        try {
          const temp = await traccar.findUserByEmail(cookie, email);
          if (temp) {
            if (temp.temporary !== true || temp.administrator === true) {
              log("error", "revoke_not_temporary", { tempUserId: temp.id });
              throw new HttpError(409, "a non-temporary user uses the share identity; not deleted");
            }
            await traccar.deleteUser(cookie, temp, email);
          }
        } catch (err) {
          if (err instanceof ForbiddenError) return send(403, { error: "forbidden" });
          throw err;
        }
        // The temporary user is gone, so every link of that owner for that object is dead
        store.markRevokedForObject(share.userId, share.kind, share.objectId, now().toISOString());
        log("info", "share_revoked", { adminId: session.id, shareId: share.id });
        res.writeHead(204, { "cache-control": "no-store" });
        return void res.end();
      }

      send(404, { error: "not found" });
    } catch (err) {
      if (err instanceof HttpError) return send(err.status, { error: err.message, ...err.extra });
      if (err instanceof UpstreamError) {
        log("warn", "traccar_unavailable", { error: err.message });
        return send(502, { error: "backend unavailable" });
      }
      log("error", "unhandled", { error: err instanceof Error ? err.name : "unknown" });
      send(500, { error: "internal error" });
    }
  });
}
