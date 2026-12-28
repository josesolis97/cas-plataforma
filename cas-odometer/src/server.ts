import { createServer, type IncomingMessage, type Server } from "node:http";
import { addDays, assertLocalDate, dateRange, localDate, localMidnight } from "./localdate";
import { detectIdle } from "./idle";
import { log } from "./log";
import { closeSegment, partial, round3 } from "./meter";
import type { Scheduler } from "./scheduler";
import { UpstreamError, type UserSession, type UserTraccar } from "./session";
import type { Meter, OdometerStore, Trip } from "./store";
import { TraccarError, type LatestPosition, type TraccarReader } from "./traccar";

export interface AppDeps {
  store: OdometerStore;
  scheduler: Pick<Scheduler, "status">;
  /** Calls made with the USER's cookie (session and device access). */
  user: UserTraccar;
  /** Technical-token reader; null when the token is not configured. */
  reader: Pick<TraccarReader, "latestPosition" | "summaryFor" | "route"> | null;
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
/** `deviceIds=all` beyond this many visible devices is refused (also the store's IN-list ceiling). */
const MAX_ALL_DEVICES = 500;
const FLEET_MAX_DAYS = 31;
const SINGLE_MAX_DAYS = 366;
/** How long the current position and today km of a device are reused, so polling does not hammer Traccar. */
const LIVE_TTL_MS = 30_000;
/** Today's idle needs every position of the day so far, so it is reused longer than the live reading. */
const IDLE_TODAY_TTL_MS = 120_000;
const REQUEST_TIMEOUT_MS = 30_000;
const HEADERS_TIMEOUT_MS = 15_000;

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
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

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Optional note: trimmed, empty becomes null, at most MAX_NOTE characters. */
function parseNote(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") throw new HttpError(400, "invalid_note");
  const note = v.trim();
  if (note.length > MAX_NOTE) throw new HttpError(400, "invalid_note");
  return note || null;
}

function parseId(raw: string): number {
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n <= 0) throw new HttpError(400, "invalid_id");
  return n;
}

const canWrite = (s: UserSession): boolean => !s.readonly && !s.deviceReadonly;

/** Live readings of a device, from the technical token. `pos` null = unknown (see `liveError`). */
interface Live {
  pos: LatestPosition | null;
  todayKm: number | null;
  liveError: "technical_token_missing" | "traccar_unavailable" | "technical_token_no_access" | "no_position" | null;
}

const meterView = (m: Meter, session: UserSession, live: Live) => {
  const cur = live.pos ? { km: live.pos.km, source: live.pos.source } : null;
  const p = partial(m.baselineKm, m.baselineSource, cur);
  return {
    deviceId: m.deviceId,
    baselineKm: m.baselineKm,
    baselineSource: m.baselineSource,
    baselineAt: m.baselineAt,
    canReset: canWrite(session),
    currentKm: live.pos ? round3(live.pos.km) : null,
    currentSource: live.pos?.source ?? null,
    positionAt: live.pos?.positionAt ?? null,
    partialKm: p.partialKm,
    sourceMismatch: p.sourceMismatch,
    clamped: p.clamped,
    todayKm: live.todayKm,
    liveError: live.liveError,
  };
};

const tripView = (t: Trip, session: UserSession) => ({
  id: t.id,
  deviceId: t.deviceId,
  startedAt: t.startedAt,
  endedAt: t.endedAt,
  km: t.km,
  source: t.source,
  sourceMismatch: t.sourceMismatch,
  clamped: t.clamped,
  userName: t.userName,
  note: t.note,
  canEdit: canWrite(session),
});

export function createApp(deps: AppDeps): Server {
  const { store, user, reader, tz } = deps;
  const now = deps.now ?? (() => new Date());
  const publicOrigin = new URL(deps.publicUrl).origin;

  /** True (and logged) when Traccar says the technical user cannot see the device */
  function lostAccess(err: unknown, deviceId: number): boolean {
    if (!(err instanceof TraccarError) || err.kind !== "access_denied") return false;
    log("warn", "odometer.traccar.access_denied", { deviceId });
    return true;
  }

  async function latest(deviceId: number): Promise<LatestPosition | null> {
    if (!reader) throw new HttpError(503, "technical_token_missing");
    try {
      return await reader.latestPosition(deviceId);
    } catch (err) {
      if (lostAccess(err, deviceId)) throw new HttpError(503, "technical_token_no_access");
      if (err instanceof TraccarError) throw new HttpError(503, "traccar_unavailable");
      throw err;
    }
  }

  const liveCache = new Map<number, { at: number; value: Live }>();

  /** Current position plus today's km (local midnight until now) of a device. Only complete answers are cached. */
  async function live(deviceId: number): Promise<Live> {
    const at = now();
    const hit = liveCache.get(deviceId);
    if (hit && at.getTime() - hit.at < LIVE_TTL_MS) return hit.value;
    if (!reader) return { pos: null, todayKm: null, liveError: "technical_token_missing" };
    let pos: LatestPosition | null;
    try {
      pos = await reader.latestPosition(deviceId);
    } catch (err) {
      if (lostAccess(err, deviceId)) return { pos: null, todayKm: null, liveError: "technical_token_no_access" };
      if (err instanceof TraccarError) return { pos: null, todayKm: null, liveError: "traccar_unavailable" };
      throw err;
    }
    let todayKm: number | null = null;
    let liveError: Live["liveError"] = pos ? null : "no_position";
    try {
      const today = await reader.summaryFor([deviceId], localMidnight(localDate(at, tz), tz), at);
      todayKm = round3(today.get(deviceId)?.km ?? 0);
    } catch (err) {
      if (!(err instanceof TraccarError)) throw err;
      liveError = lostAccess(err, deviceId) ? "technical_token_no_access" : "traccar_unavailable";
    }
    const value: Live = { pos, todayKm, liveError };
    if (!liveError) liveCache.set(deviceId, { at: at.getTime(), value });
    return value;
  }

  interface IdleToday {
    date: string;
    asOf: string;
    episodes: { startedAt: string; endedAt: string; durationMs: number }[];
  }
  const idleTodayCache = new Map<number, { at: number; date: string; value: Promise<IdleToday> }>();

  /** Ralentí de hoy (medianoche local hasta ahora), con las mismas reglas que los días cerrados. No se guarda. */
  function idleToday(deviceId: number): Promise<IdleToday> {
    if (!reader) throw new HttpError(503, "technical_token_missing");
    const at = now();
    const date = localDate(at, tz);
    const hit = idleTodayCache.get(deviceId);
    if (hit && hit.date === date && at.getTime() - hit.at < IDLE_TODAY_TTL_MS) return hit.value;
    for (const [id, c] of idleTodayCache) if (at.getTime() - c.at >= IDLE_TODAY_TTL_MS) idleTodayCache.delete(id);
    const value = reader.route(deviceId, localMidnight(date, tz), at).then(
      (points) => ({
        date,
        asOf: at.toISOString(),
        episodes: detectIdle(points).map((e) => ({
          startedAt: new Date(e.startMs).toISOString(),
          endedAt: new Date(e.endMs).toISOString(),
          durationMs: e.endMs - e.startMs,
        })),
      }),
      (err: unknown) => {
        // A failed read is not reused
        if (idleTodayCache.get(deviceId)?.value === value) idleTodayCache.delete(deviceId);
        if (lostAccess(err, deviceId)) throw new HttpError(503, "technical_token_no_access");
        if (err instanceof TraccarError) throw new HttpError(503, "traccar_unavailable");
        throw err;
      },
    );
    // The promise is cached so simultaneous panels share a single Traccar read
    idleTodayCache.set(deviceId, { at: at.getTime(), date, value });
    return value;
  }

  /** Query `deviceIds` (`all` or a comma list) plus `from`/`to`, checked against the user's visible devices. */
  async function selection(url: URL, cookie: string): Promise<{ ids: number[]; devices: { id: number; name: string }[]; from: string; to: string }> {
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

    const visible = await user.visibleDevices(cookie);
    if (all && visible.length > MAX_ALL_DEVICES) throw new HttpError(400, "too_many_devices");
    const byId = new Map(visible.map((d) => [d.id, d]));
    if (!all && !requested.every((id) => byId.has(id))) throw new HttpError(403, "forbidden_device");
    const devices = (all ? visible : requested.map((id) => byId.get(id)!)).sort((a, b) => a.id - b.id);
    return { ids: devices.map((d) => d.id), devices, from, to };
  }

  async function route(req: IncomingMessage, path: string, url: URL, send: (status: number, body: unknown) => void) {
    const method = req.method ?? "GET";
    const rest = path.slice(PREFIX.length);
    const meterMatch = /^\/meter\/([^/]+)(\/reset)?$/.exec(rest);
    const idleTodayMatch = /^\/idle\/today\/([^/]+)$/.exec(rest);
    const tripMatch = /^\/trips\/([^/]+)$/.exec(rest);
    const known =
      (meterMatch && (meterMatch[2] ? method === "POST" : method === "GET")) ||
      ((rest === "/daily" || rest === "/trips" || rest === "/idle") && method === "GET") ||
      (idleTodayMatch && method === "GET") ||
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
    // Writes never trust the cache: a revoked session, a readonly flip or a lost device apply at once.
    const fresh = { fresh: method !== "GET" };
    const session = await user.session(cookie, fresh);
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
      }
      const lv = await live(deviceId);
      if (meter.baselineKm === null && lv.pos && store.fillBaseline(deviceId, lv.pos, now().toISOString())) {
        // Seeded before the device had a position: it starts counting now.
        meter = store.meter(deviceId)!;
      }
      return send(200, meterView(meter, session, lv));
    }

    if (idleTodayMatch) {
      const deviceId = parseId(idleTodayMatch[1]!);
      if (!(await user.visibleDevices(cookie)).some((d) => d.id === deviceId)) throw new HttpError(403, "forbidden_device");
      return send(200, { deviceId, ...(await idleToday(deviceId)) });
    }

    if (rest === "/idle") {
      const sel = await selection(url, cookie);
      // Solo días cerrados (hoy no se calcula). processedDays dice cuántos de esos días ya tiene calculados cada
      // dispositivo: menos que closedDays = el historial se está cargando o el grupo no tiene el control activado.
      const yesterday = addDays(localDate(now(), tz), -1);
      const last = yesterday < sel.to ? yesterday : sel.to;
      const closedDays = last < sel.from ? 0 : dateRange(sel.from, last).length;
      const counts = closedDays ? store.idleDoneCounts(sel.ids, sel.from, last) : new Map<number, number>();
      const episodes = closedDays ? store.idleRows(sel.ids, sel.from, last) : [];
      return send(200, {
        devices: sel.devices.map((d) => ({ ...d, processedDays: counts.get(d.id) ?? 0 })),
        episodes,
        closedDays,
        lastClosedDate: closedDays ? last : null,
      });
    }

    if (rest === "/daily") {
      const sel = await selection(url, cookie);
      // Zero-filled: every device x every closed day, so "no data" and "0 km" read the same way in tables and exports.
      const last = store.lastCompletedDate();
      const stored = new Map(store.dailyRowsFor(sel.ids, sel.from, sel.to).map((r) => [`${r.date}|${r.deviceId}`, r]));
      const rows = [];
      if (last) {
        for (const date of dateRange(sel.from, last < sel.to ? last : sel.to)) {
          for (const id of sel.ids) rows.push(stored.get(`${date}|${id}`) ?? { deviceId: id, date, km: 0, source: "none" });
        }
      }
      return send(200, { devices: sel.devices, rows, lastClosedDate: last });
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
    // Same answer as a missing trip, so ids cannot be probed for devices the user cannot see.
    if (!(await user.canSeeDevice(cookie, trip.deviceId, fresh))) return send(404, { error: "not_found" });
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
    if (!(await user.canSeeDevice(cookie, deviceId, { fresh: true }))) return send(403, { error: "forbidden_device" });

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
    liveCache.delete(deviceId);
    log("info", "odometer.meter.reset", { deviceId, userId: session.id, tripId: result.trip.id, km: result.trip.km });
    const fresh: Live = { pos, todayKm: null, liveError: null };
    return send(201, { trip: tripView(result.trip, session), meter: meterView(result.meter, session, fresh) });
  }

  const server = createServer(async (req, res) => {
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
      // Exact path only: a trailing slash is not health, so a proxy rule matching "/health" cannot be bypassed.
      if (req.method === "GET" && url.pathname === `${PREFIX}/health`) {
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
      if (err instanceof HttpError) {
        // The unread rest of an oversized body is being discarded; do not reuse the connection afterwards.
        if (err.status === 413) res.setHeader("connection", "close");
        return send(err.status, { error: err.code });
      }
      if (err instanceof UpstreamError) return send(503, { error: "traccar_unavailable" });
      log("error", "odometer.request.failed", { error: err });
      send(500, { error: "internal" });
    }
  });
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  return server;
}
