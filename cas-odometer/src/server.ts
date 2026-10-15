import { createServer, type IncomingMessage, type Server } from "node:http";
import { addDays, assertLocalDate, localMidnight } from "./localdate";
import { log } from "./log";
import { closeSegment } from "./meter";
import type { Scheduler } from "./scheduler";
import { UpstreamError, type UserSession, type UserTraccar } from "./session";
import type { Baseline, Meter, OdometerStore, Trip } from "./store";
import { TraccarError, type TraccarReader } from "./traccar";

export interface AppDeps {
  store: OdometerStore;
  scheduler: Pick<Scheduler, "status">;
  /** Calls made with the USER's cookie (session and device access). */
  user: UserTraccar;
  /** Technical-token reader; null when the token is not configured. */
  reader: Pick<TraccarReader, "latestPosition"> | null;
  /** Public site URL; browsers must send an Origin/Referer that matches it on writes. */
  publicUrl: string;
  /** IANA zone that defines a "day". */
  tz: string;
  now?: () => Date;
}

const PREFIX = "/odometer-api";
const MAX_NOTE = 500;
const MAX_BODY_BYTES = 8 * 1024;
const MAX_DEVICE_IDS = 200;
const FLEET_MAX_DAYS = 31;
const SINGLE_MAX_DAYS = 366;

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

const firstHeader = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, "body_too_large");
    chunks.push(chunk as Buffer);
  }
  if (size === 0) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "invalid_body");
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Optional note: trimmed, empty becomes null, at most MAX_NOTE characters. */
function parseNote(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || v.length > MAX_NOTE) throw new HttpError(400, "invalid_note");
  return v.trim() || null;
}

function parseId(raw: string): number {
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n <= 0) throw new HttpError(400, "invalid_id");
  return n;
}

const canWrite = (s: UserSession): boolean => !s.readonly && !s.deviceReadonly;

const meterView = (m: Meter, session: UserSession) => ({
  deviceId: m.deviceId,
  baselineKm: m.baselineKm,
  baselineSource: m.baselineSource,
  baselineAt: m.baselineAt,
  canReset: canWrite(session),
});

const tripView = (t: Trip, session: UserSession) => ({
  id: t.id,
  deviceId: t.deviceId,
  startedAt: t.startedAt,
  endedAt: t.endedAt,
  km: t.km,
  source: t.source,
  sourceMismatch: t.sourceMismatch,
  userName: t.userName,
  note: t.note,
  canEdit: canWrite(session),
});

export function createApp(deps: AppDeps): Server {
  const { store, user, reader, tz } = deps;
  const now = deps.now ?? (() => new Date());
  const publicOrigin = new URL(deps.publicUrl).origin;

  async function latest(deviceId: number): Promise<Baseline | null> {
    if (!reader) throw new HttpError(503, "technical_token_missing");
    try {
      return await reader.latestPosition(deviceId);
    } catch (err) {
      if (err instanceof TraccarError) throw new HttpError(503, "traccar_unavailable");
      throw err;
    }
  }

  /** Query `deviceIds` (`all` or a comma list) plus `from`/`to`, checked against the user's visible devices. */
  async function selection(url: URL, cookie: string): Promise<{ ids: number[]; from: string; to: string }> {
    const from = url.searchParams.get("from") ?? "";
    const to = url.searchParams.get("to") ?? "";
    try {
      assertLocalDate(from);
      assertLocalDate(to);
    } catch {
      throw new HttpError(400, "invalid_range");
    }
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
    if (days < 1) throw new HttpError(400, "invalid_range");

    const raw = url.searchParams.get("deviceIds") ?? "";
    const all = raw === "all";
    let requested: number[] = [];
    if (!all) {
      const parts = raw.split(",");
      if (!raw || parts.length > MAX_DEVICE_IDS || !parts.every((p) => /^[1-9]\d{0,14}$/.test(p))) throw new HttpError(400, "invalid_devices");
      requested = [...new Set(parts.map(Number))];
    }
    const single = !all && requested.length === 1;
    if (days > (single ? SINGLE_MAX_DAYS : FLEET_MAX_DAYS)) throw new HttpError(400, "range_too_large");

    if (single) {
      if (!(await user.canSeeDevice(cookie, requested[0]!))) throw new HttpError(403, "forbidden_device");
      return { ids: requested, from, to };
    }
    const visible = (await user.visibleDevices(cookie)).map((d) => d.id);
    if (all) return { ids: visible, from, to };
    const allowed = new Set(visible);
    if (!requested.every((id) => allowed.has(id))) throw new HttpError(403, "forbidden_device");
    return { ids: requested, from, to };
  }

  async function route(req: IncomingMessage, path: string, url: URL, send: (status: number, body: unknown) => void) {
    const method = req.method ?? "GET";
    const rest = path.slice(PREFIX.length);
    const meterMatch = /^\/meter\/([^/]+)(\/reset)?$/.exec(rest);
    const tripMatch = /^\/trips\/([^/]+)$/.exec(rest);
    const known =
      (meterMatch && (meterMatch[2] ? method === "POST" : method === "GET")) ||
      ((rest === "/daily" || rest === "/trips") && method === "GET") ||
      (tripMatch && (method === "PATCH" || method === "DELETE"));
    if (!known) return send(404, { error: "not_found" });

    // CSRF: writes must be JSON (not sendable by a plain cross-site form) and same-origin by Origin, else Referer.
    if (method !== "GET") {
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
      if (from !== undefined && from !== publicOrigin) return send(403, { error: "forbidden_origin" });
      if (method !== "DELETE" && !/^application\/json\s*(;|$)/i.test(firstHeader(req.headers["content-type"]) ?? "")) {
        return send(415, { error: "content_type" });
      }
    }

    const cookie = firstHeader(req.headers.cookie);
    const session = await user.session(cookie);
    if (!session || !cookie) return send(401, { error: "unauthorized" });
    const writable = canWrite(session);

    if (meterMatch) {
      const deviceId = parseId(meterMatch[1]!);
      if (meterMatch[2]) return reset(req, deviceId, cookie, session, send);
      if (!(await user.canSeeDevice(cookie, deviceId))) return send(403, { error: "forbidden_device" });
      let meter = store.meter(deviceId);
      if (!meter) {
        const pos = await latest(deviceId);
        store.seedMeter(deviceId, pos, now().toISOString());
        meter = store.meter(deviceId)!;
      } else if (meter.baselineKm === null && reader) {
        // Seeded before the device had a position: complete it now, but never fail a read over it.
        try {
          const pos = await latest(deviceId);
          if (pos && store.fillBaseline(deviceId, pos, now().toISOString())) meter = store.meter(deviceId)!;
        } catch (err) {
          if (!(err instanceof HttpError)) throw err;
        }
      }
      return send(200, meterView(meter, session));
    }

    if (rest === "/daily") {
      const sel = await selection(url, cookie);
      return send(200, { rows: store.dailyRowsFor(sel.ids, sel.from, sel.to), lastClosedDate: store.lastCompletedDate() });
    }

    if (rest === "/trips") {
      const sel = await selection(url, cookie);
      const fromIso = localMidnight(sel.from, tz).toISOString();
      const toIso = localMidnight(addDays(sel.to, 1), tz).toISOString();
      return send(200, { trips: store.trips(sel.ids, fromIso, toIso).map((t) => tripView(t, session)) });
    }

    // PATCH / DELETE /trips/:id
    if (!writable) return send(403, { error: "readonly" });
    const id = parseId(tripMatch![1]!);
    let note: string | null = null;
    if (method === "PATCH") {
      const body = await readJson(req);
      if (!isObject(body) || Object.keys(body).some((k) => k !== "note") || !("note" in body)) throw new HttpError(400, "invalid_body");
      note = parseNote(body.note);
    }
    const trip = store.trip(id);
    if (!trip) return send(404, { error: "not_found" });
    if (!(await user.canSeeDevice(cookie, trip.deviceId))) return send(403, { error: "forbidden_device" });
    if (method === "DELETE") {
      if (!store.softDelete(id, session.id, now().toISOString())) return send(404, { error: "not_found" });
      log("info", "odometer.trip.deleted", { tripId: id, deviceId: trip.deviceId, userId: session.id });
      return send(204, null);
    }
    const updated = store.setNote(id, note, now().toISOString());
    if (!updated) return send(404, { error: "not_found" });
    return send(200, tripView(updated, session));
  }

  async function reset(req: IncomingMessage, deviceId: number, cookie: string, session: UserSession, send: (status: number, body: unknown) => void) {
    if (!canWrite(session)) return send(403, { error: "readonly" });
    const body = await readJson(req);
    if (!isObject(body) || typeof body.expectedBaselineAt !== "string" || !body.expectedBaselineAt) throw new HttpError(400, "invalid_body");
    const expected = body.expectedBaselineAt;
    const note = parseNote(body.note);
    if (!(await user.canSeeDevice(cookie, deviceId))) return send(403, { error: "forbidden_device" });

    const meter = store.meter(deviceId);
    if (!meter) return send(404, { error: "no_meter" });
    if (meter.baselineAt !== expected) return send(409, { error: "stale_meter" });
    if (meter.baselineKm === null) return send(422, { error: "no_baseline" });

    // The Traccar read can take a while: another reset may win meanwhile, which the store's compare-and-swap catches.
    const pos = await latest(deviceId);
    if (!pos) return send(422, { error: "no_position" });
    const at = now().toISOString();
    const result = store.resetMeter({
      deviceId,
      expectedBaselineAt: expected,
      draft: closeSegment(meter, pos, at),
      newBaseline: pos,
      at,
      user: { id: session.id, name: session.name },
      note,
    });
    if (!result) return send(409, { error: "stale_meter" });
    log("info", "odometer.meter.reset", { deviceId, userId: session.id, tripId: result.trip.id, km: result.trip.km });
    return send(201, { trip: tripView(result.trip, session), meter: meterView(result.meter, session) });
  }

  return createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      if (status === 204) {
        res.writeHead(204, { "cache-control": "no-store" });
        return res.end();
      }
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const path = url.pathname.replace(/\/+$/, "") || "/";
      if (req.method === "GET" && path === `${PREFIX}/health`) {
        let db: "ok" | "error" = "ok";
        try {
          store.pragma("journal_mode");
        } catch {
          db = "error";
        }
        // Scheduler trouble (e.g. Traccar down) is reported but is not a liveness failure: restarting would not help.
        return send(db === "ok" ? 200 : 503, { status: db === "ok" ? "ok" : "degraded", db, scheduler: deps.scheduler.status() });
      }
      if (!path.startsWith(`${PREFIX}/`)) return send(404, { error: "not_found" });
      await route(req, path, url, send);
    } catch (err) {
      if (err instanceof HttpError) return send(err.status, { error: err.code });
      if (err instanceof UpstreamError) return send(503, { error: "traccar_unavailable" });
      log("error", "odometer.request.failed", { error: err });
      send(500, { error: "internal" });
    }
  });
}
