import { createServer, type IncomingMessage, type Server } from "node:http";
import { capabilities, parseOrder, progress, toCommand, type Order, type Progress } from "./camera";
import type { LogFn } from "./log";
import { UpstreamError, type UnitGateway, type UserTraccar } from "./traccar";

export interface AppDeps {
  user: UserTraccar;
  /** null when the technical token is not configured: no unit offers a camera. */
  gateway: UnitGateway | null;
  /** Units with a camera; every other one is refused, whatever the technical user can see. */
  deviceIds: ReadonlySet<number>;
  /** Browser writes must come from this origin. */
  publicUrl: string;
  log: LogFn;
  now?: () => number;
}

interface Request {
  order: Order;
  sentAt: number;
  userName: string;
  progress: Progress;
  checkedAt: number;
}

const MAX_BODY_BYTES = 2048;
/** Several panels polling the same unit share one read of Traccar */
const PROGRESS_TTL_MS = 4000;
const ATTRIBUTES_TTL_MS = 60_000;
/** Finished requests are shown for a while, then forgotten */
const KEEP_MS = 10 * 60_000;

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, "body_too_large");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "invalid_body");
  }
}

const isPending = (p: Progress): boolean => p.state === "waiting" || p.state === "sending";

export function createApp(deps: AppDeps): Server {
  const { user, gateway, log } = deps;
  const now = deps.now ?? Date.now;
  const origin = new URL(deps.publicUrl).origin;
  // In memory on purpose: after a restart the photo or video still arrives, only its progress is lost
  const requests = new Map<number, Request>();
  const attributes = new Map<number, { at: number; value: Record<string, unknown> | null }>();

  async function unitAttributes(id: number): Promise<Record<string, unknown> | null> {
    if (!gateway || !deps.deviceIds.has(id)) return null;
    const hit = attributes.get(id);
    if (hit && now() - hit.at < ATTRIBUTES_TTL_MS) return hit.value;
    const value = await gateway.attributes(id);
    attributes.set(id, { at: now(), value });
    return value;
  }

  async function current(id: number): Promise<Request | null> {
    const r = requests.get(id);
    if (!r || !gateway) return null;
    if (isPending(r.progress) && now() - r.checkedAt >= PROGRESS_TTL_MS) {
      r.checkedAt = now();
      r.progress = progress(r.order, r.sentAt, await gateway.events(id, new Date(r.sentAt), new Date(now() + 60_000)), now());
      if (!isPending(r.progress)) log("info", "camera.finished", { deviceId: id, ...r.progress, seconds: Math.round((now() - r.sentAt) / 1000) });
    }
    if (!isPending(r.progress) && now() - r.checkedAt > KEEP_MS) {
      requests.delete(id);
      return null;
    }
    return r;
  }

  const view = (r: Request | null) =>
    r && { ...r.order, ...r.progress, sentAt: new Date(r.sentAt).toISOString(), userName: r.userName };

  async function handle(req: IncomingMessage): Promise<{ status: number; body: unknown }> {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path === "/camera-api/health") return { status: 200, body: { ok: true, configured: gateway !== null } };
    const match = /^\/camera-api\/units\/([1-9]\d{0,14})(\/requests)?$/.exec(path);
    if (!match) throw new HttpError(404, "not_found");
    const id = Number(match[1]);
    const write = match[2] !== undefined;
    if (req.method !== (write ? "POST" : "GET")) throw new HttpError(405, "method_not_allowed");
    if (write) {
      if (req.headers.origin !== origin) throw new HttpError(403, "forbidden_origin");
      if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) throw new HttpError(415, "content_type");
    }

    const cookie = req.headers.cookie;
    const session = await user.session(cookie);
    if (!session || !cookie) throw new HttpError(401, "unauthorized");
    if (session.temporary || !(await user.canSeeDevice(cookie, id))) throw new HttpError(403, "forbidden_device");

    const attrs = await unitAttributes(id);
    if (!write) {
      if (!attrs) return { status: 200, body: { photo: [], video: [], request: null } };
      return { status: 200, body: { ...capabilities(attrs), request: view(await current(id)) } };
    }

    if (!attrs || !gateway) throw new HttpError(404, "no_camera");
    const order = parseOrder(await readJson(req), capabilities(attrs), now());
    if (typeof order === "string") throw new HttpError(400, order);
    const last = await current(id);
    if (last && isPending(last.progress)) throw new HttpError(409, "request_pending");
    // Another click may have got here while Traccar was being read
    if (requests.get(id) !== (last ?? undefined)) throw new HttpError(409, "request_pending");

    const sentAt = now();
    const request: Request = { order, sentAt, userName: session.name, progress: { state: "waiting", failure: null }, checkedAt: sentAt };
    // Stored before sending, so two simultaneous requests cannot both reach the unit
    requests.set(id, request);
    try {
      if ((await gateway.send(id, toCommand(order))) === "offline") throw new HttpError(409, "unit_offline");
    } catch (err) {
      requests.delete(id);
      throw err;
    }
    log("info", "camera.requested", { deviceId: id, userId: session.id, command: toCommand(order) });
    return { status: 202, body: view(request) };
  }

  const server = createServer((req, res) => {
    const answer = (status: number, body: unknown): void => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    handle(req).then(
      ({ status, body }) => answer(status, body),
      (err: unknown) => {
        // The rest of an unread body would be taken as the next request on this connection
        if (!req.complete) res.setHeader("connection", "close");
        if (err instanceof HttpError) return answer(err.status, { error: err.code });
        const upstream = err instanceof UpstreamError;
        log("error", upstream ? "camera.traccar_failed" : "camera.unexpected", { error: err instanceof Error ? err.message : "unknown" });
        answer(upstream ? 503 : 500, { error: upstream ? "traccar_unavailable" : "internal" });
      },
    );
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  return server;
}
