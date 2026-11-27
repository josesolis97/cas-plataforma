import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import {
  DOC_TYPE_ORDER,
  compareExpiry,
  daysLeft,
  docStatus,
  isAlert,
  isDocType,
  nextRolloverAt,
  type DocStatus,
  type DocType,
} from "./expiry";
import type { Readable } from "node:stream";
import { FileNameError, MAX_FILE_BYTES, UploadError, contentDisposition, isFileMime, parseFileName, type FileMime, type FileStorage } from "./files";
import { localDate } from "./localdate";
import { PositionsError, windowCount, type PositionsErrorKind, type PositionsReader } from "./positions";
import { log as defaultLog, type LogFn } from "./log";
import { UpstreamError, type UserSession, type UserTraccar } from "./session";
import {
  DuplicateFileError,
  InvalidOrderError,
  InvalidStopError,
  MAX_STOPS,
  StopDuplicateError,
  StopHasRemitosError,
  StopsChangedError,
  TooManyFilesError,
  TooManyStopsError,
  TripClosedError,
  TripOpenExistsError,
  TripValidationError,
  type RemitoFile,
  type StopInput,
  type Trip,
} from "./trips-store";
import { parseClose, parseNotesPatch, parseOpenTrip, parseRemito, parseRemitoPatch, parseStopBody, parseStopIds, parseStopLink, parseStopOrder, parseTripListQuery, type FieldError, type Parsed } from "./trips-validate";
import { buildStopsSection } from "./stopsnapshot";
import { evaluateStops, foldStops, initStops, type PlannedStop, type StopStatus } from "./stopvisits";
import { closeBuilder, finishAccumulator, foldWindow, initAccumulator, type PositionInput, type TripSummary } from "./tripsnapshot";
import { classifyArea, parseWkt } from "./wkt";
import { DuplicateTypeError, ValidationError, type DocFields, type DocRow, type DocsStore } from "./store";

export interface AppDeps {
  store: DocsStore;
  /** Uploaded files on disk. */
  files: FileStorage;
  /** Calls made with the USER's cookie (session and device access). */
  user: UserTraccar;
  /** Reads a trip's positions from Traccar for the close step. Without it closing a trip answers 503. */
  positions?: PositionsReader;
  /** Public site URL; browsers must send an Origin/Referer that matches it on writes. */
  publicUrl: string;
  /** IANA zone that defines a "day". */
  tz: string;
  now?: () => Date;
  /** Minimum stay (ms) for a stop visit; defaults to the stop-visit default. */
  stopMinDwellMs?: number;
  log?: LogFn;
  /** Time allowed to receive a request; uploads get the longer one (slow mobile links), everything else the short one. */
  timeouts?: { requestMs?: number; uploadMs?: number };
  /** Upload admission: concurrent uploads, and the free space the volume must keep. */
  limits?: { maxUploads?: number; minFreeBytes?: number; /** Trip closes reading Traccar at the same time. */ maxCloses?: number };
}

export const PREFIX = "/docs-api";
const MAX_BODY_BYTES = 8 * 1024;
/** Remito bodies carry their lines, so they get a larger limit. */
const MAX_REMITO_BODY_BYTES = 32 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 180_000;
const MAX_CONCURRENT_UPLOADS = 4;
const MIN_FREE_BYTES = 100 * 1024 * 1024;
/** A close holds a Traccar read for up to the positions budget, so only a few may run at once. */
const MAX_CONCURRENT_CLOSES = 4;
const HEADERS_TIMEOUT_MS = 15_000;

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

const STATUS_BAD_REQUEST = 400;
const STATUS_UNPROCESSABLE = 422;
/** nginx's code for "client closed the request"; only ever logged, since nobody is left to receive it. */
const STATUS_CLIENT_CLOSED = 499;

/** Request-body validation failures, answered as `{ errors: [{ code, field }] }`. */
class FieldErrors extends Error {
  constructor(readonly errors: FieldError[]) {
    super("invalid fields");
  }
  /** A trip longer than the 7-day cap is semantically unprocessable (422); everything else is a plain 400. */
  get status(): number {
    return this.errors.some((e) => e.code === "trip_too_long") ? STATUS_UNPROCESSABLE : STATUS_BAD_REQUEST;
  }
}

/** The parsed value, or a 400/422 `FieldErrors` listing every invalid field. */
function must<T>(parsed: Parsed<T>): T {
  if (!parsed.ok) throw new FieldErrors(parsed.errors);
  return parsed.value;
}

/**
 * HTTP answer for a failed positions read. 401 here means the caller's Traccar session expired while the close was in
 * progress (the route itself already checked it). A trip over the cap answers like the validator does, so the client
 * sees one `trip_too_long` shape whichever side noticed.
 */
function positionsAnswer(kind: PositionsErrorKind): { status: number; body: unknown } {
  switch (kind) {
    case "unauthorized":
      return { status: 401, body: { error: "unauthorized" } };
    case "not_found":
      return { status: 404, body: { error: "not_found" } };
    case "trip_too_long":
      return { status: STATUS_UNPROCESSABLE, body: { errors: [{ code: "trip_too_long", field: "endedAt" }] } };
    case "unavailable":
      return { status: 503, body: { error: "traccar_unavailable" } };
    case "aborted":
      return { status: STATUS_CLIENT_CLOSED, body: { error: "client_closed" } };
  }
}

/** Why a close failed, as `kind` (a stable code) and `status` (what the client got), for the close_failed log. */
function closeFailure(err: unknown): { kind: string; status: number } {
  if (err instanceof PositionsError) return { kind: err.kind, status: positionsAnswer(err.kind).status };
  if (err instanceof HttpError) return { kind: err.code, status: err.status };
  if (err instanceof FieldErrors) return { kind: err.errors[0]?.code ?? "invalid_fields", status: err.status };
  if (err instanceof TripClosedError) return { kind: "trip_closed", status: 409 };
  if (err instanceof StopsChangedError) return { kind: "stops_changed", status: 409 };
  if (err instanceof UpstreamError) return { kind: "upstream_unavailable", status: 503 };
  return { kind: "internal", status: 500 };
}

/** The two upload routes (document file, remito file): they get the long timeout, everything else the short one. */
const UPLOAD_ROUTES = [
  { method: "PUT", url: /^\/docs-api\/documents\/[^/]+\/file\/*(\?|$)/ },
  { method: "POST", url: /^\/docs-api\/remitos\/[^/]+\/files\/*(\?|$)/ },
];
const isUploadRequest = (method: string | undefined, url: string): boolean => UPLOAD_ROUTES.some((r) => r.method === method && r.url.test(url));

type Send = (status: number, body: unknown) => void;

const firstHeader = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

/**
 * Reads a small JSON body. Past the limit it stops buffering, keeps discarding the rest (bounded by the server's
 * requestTimeout) so the 413 can still be delivered, and fails.
 */
function readJson(req: IncomingMessage, limit = MAX_BODY_BYTES): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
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

function parseId(raw: string): number {
  const n = Number(raw);
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(n) || n <= 0) throw new HttpError(400, "invalid_id");
  return n;
}

const canWrite = (s: UserSession): boolean => !s.readonly && !s.deviceReadonly;

const FIELD_KEYS = ["expiresOn", "number", "issuer", "notes"] as const;

/** The editable fields present in `body`; unknown keys (and `allowed` violations) make the body invalid. */
function parseFields(body: Record<string, unknown>, extra: readonly string[]): DocFields {
  const allowed = new Set<string>([...FIELD_KEYS, ...extra]);
  if (Object.keys(body).some((k) => !allowed.has(k))) throw new HttpError(400, "invalid_body");
  const fields: Record<string, unknown> = {};
  for (const k of FIELD_KEYS) if (k in body) fields[k] = body[k];
  // Wrong value types are rejected by the store as invalid_date / invalid_field.
  return fields as DocFields;
}

export interface DocView {
  id: number;
  deviceId: number;
  type: DocType;
  expiresOn: string | null;
  daysLeft: number | null;
  status: DocStatus;
  number: string | null;
  issuer: string | null;
  notes: string | null;
  file: { name: string; mime: string; size: number; uploadedAt: string } | null;
}

export function docView(d: DocRow, today: string): DocView {
  const days = daysLeft(d.expiresOn, today);
  return {
    id: d.id,
    deviceId: d.deviceId,
    type: d.type,
    expiresOn: d.expiresOn,
    daysLeft: days,
    status: docStatus(d.type, days),
    number: d.number,
    issuer: d.issuer,
    notes: d.notes,
    file: d.file ? { name: d.file.name, mime: d.file.mime, size: d.file.size, uploadedAt: d.file.uploadedAt } : null,
  };
}

export type ExpiryItem =
  | ({ kind: "document"; deviceName: string } & DocView)
  | { kind: "missing"; deviceId: number; deviceName: string; type: DocType; status: "missing"; daysLeft: null };

/**
 * One row per (visible device, type): the stored document, else a virtual "missing" row. Documents of devices outside
 * `devices` are never looked at. Sorted for display.
 */
export function expiryItems(devices: { id: number; name: string }[], docs: DocRow[], today: string): ExpiryItem[] {
  const byKey = new Map(docs.map((d) => [`${d.deviceId}|${d.type}`, d]));
  const items: ExpiryItem[] = [];
  for (const dev of devices) {
    for (const type of DOC_TYPE_ORDER) {
      const doc = byKey.get(`${dev.id}|${type}`);
      items.push(
        doc
          ? { kind: "document", deviceName: dev.name, ...docView(doc, today) }
          : { kind: "missing", deviceId: dev.id, deviceName: dev.name, type, status: "missing", daysLeft: null },
      );
    }
  }
  return items.sort(compareExpiry);
}

export function createApp(deps: AppDeps): Server {
  const { store, files, user, tz } = deps;
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? defaultLog;
  const requestMs = deps.timeouts?.requestMs ?? REQUEST_TIMEOUT_MS;
  const uploadMs = Math.max(deps.timeouts?.uploadMs ?? UPLOAD_TIMEOUT_MS, requestMs);
  const maxUploads = deps.limits?.maxUploads ?? MAX_CONCURRENT_UPLOADS;
  const minFreeBytes = deps.limits?.minFreeBytes ?? MIN_FREE_BYTES;
  const maxCloses = deps.limits?.maxCloses ?? MAX_CONCURRENT_CLOSES;
  let uploading = 0;
  /** Trips whose close is reading positions right now. */
  const closing = new Set<number>();
  /**
   * Stop writes and remito-stop link writes of a trip must not slip in while its close is reading positions: the close
   * evaluates the stops and links it read first. Call before such a write; the close itself re-checks at commit.
   */
  function refuseWhileClosing(tripId: number): void {
    if (closing.has(tripId)) throw new HttpError(409, "close_in_progress");
  }
  const publicOrigin = new URL(deps.publicUrl).origin;
  const NOT_FOUND = new HttpError(404, "not_found");

  /**
   * CSRF: writes must be same-origin by Origin, else Referer, and carry a body type a plain cross-site form cannot send:
   * JSON, or for a file upload one of the three file types (both force a CORS preflight).
   */
  function assertSameOrigin(req: IncomingMessage, method: string, body: "json" | "file"): void {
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
    // Browsers always send Origin on POST/PATCH/DELETE fetches; a write with neither header is not a browser of ours.
    if (from === undefined || from !== publicOrigin) throw new HttpError(403, "forbidden_origin");
    if (method === "DELETE") return;
    const type = firstHeader(req.headers["content-type"]);
    if (body === "file" ? isFileMime(type) === null : !/^application\/json\s*(;|$)/i.test(type ?? "")) {
      throw new HttpError(415, "content_type");
    }
  }

  async function route(req: IncomingMessage, res: ServerResponse, path: string, send: Send): Promise<void> {
    const method = req.method ?? "GET";
    const rest = path.slice(PREFIX.length);
    const deviceDocs = /^\/devices\/([^/]+)\/documents$/.exec(rest);
    const docById = /^\/documents\/([^/]+)$/.exec(rest);
    const docFile = /^\/documents\/([^/]+)\/file$/.exec(rest);
    const deviceTrips = /^\/devices\/([^/]+)\/trips$/.exec(rest);
    const tripById = /^\/trips\/([^/]+)$/.exec(rest);
    const tripRemitos = /^\/trips\/([^/]+)\/remitos$/.exec(rest);
    const tripClose = /^\/trips\/([^/]+)\/close$/.exec(rest);
    const remitoById = /^\/remitos\/([^/]+)$/.exec(rest);
    const remitoFiles = /^\/remitos\/([^/]+)\/files$/.exec(rest);
    const remitoFile = /^\/remitos\/([^/]+)\/files\/([^/]+)$/.exec(rest);
    const tripStops = /^\/trips\/([^/]+)\/stops$/.exec(rest);
    const tripStopsOrder = /^\/trips\/([^/]+)\/stops\/order$/.exec(rest);
    const tripStop = /^\/trips\/([^/]+)\/stops\/([^/]+)$/.exec(rest);
    const tripsList = rest === "/trips";
    const geofences = rest === "/geofences";
    const known =
      (deviceTrips && (method === "POST" || method === "GET")) ||
      (tripById && (method === "GET" || method === "PATCH" || method === "DELETE")) ||
      (tripRemitos && method === "POST") ||
      (tripClose && method === "POST") ||
      (remitoById && (method === "PATCH" || method === "DELETE")) ||
      (remitoFiles && method === "POST") ||
      (remitoFile && (method === "GET" || method === "DELETE")) ||
      (tripStops && method === "POST") ||
      (tripStopsOrder && method === "PUT") ||
      (tripStop && !tripStopsOrder && method === "DELETE") ||
      (tripsList && method === "GET") ||
      (geofences && method === "GET") ||
      (deviceDocs && (method === "POST" || method === "GET")) ||
      (docById && (method === "PATCH" || method === "DELETE")) ||
      (docFile && (method === "PUT" || method === "DELETE" || method === "GET")) ||
      (rest === "/expiries" && method === "GET");
    if (!known) return send(404, { error: "not_found" });

    const write = method !== "GET";
    if (write) assertSameOrigin(req, method, docFile || remitoFiles ? "file" : "json");

    const cookie = firstHeader(req.headers.cookie);
    // Writes never trust the cache: a revoked session, a readonly flip or a lost device apply at once.
    // File downloads are the same: the bytes are the sensitive part, so access is re-verified on every request.
    const fresh = { fresh: write || docFile !== null || remitoFile !== null };
    const session = await user.session(cookie, fresh);
    if (!session || !cookie) return send(401, { error: "unauthorized" });
    // Trips are gated per user by the Traccar attribute `casTrips` (no admin bypass), before readonly and before any lookup,
    // so a refused caller learns nothing about which trips, remitos or devices exist. Document routes are unaffected.
    const tripsRoute = deviceTrips || tripById || tripRemitos || tripClose || remitoById || remitoFiles || remitoFile || tripStops || tripStopsOrder || tripStop || tripsList || geofences;
    if (tripsRoute && !session.casTrips) return send(403, { error: "trips_forbidden" });
    // Read-only callers are refused before anything reveals whether the target exists or is visible.
    if (write && !canWrite(session)) return send(403, { error: "readonly" });
    const today = localDate(now(), tz);

    if (rest === "/expiries") {
      // Everything derives from the caller's own visible devices; if Traccar cannot answer this fails closed (503).
      const devices = await user.visibleDevices(cookie);
      const items = expiryItems(devices, store.listByDevices(devices.map((d) => d.id)), today);
      return send(200, {
        asOf: today,
        nextRolloverAt: nextRolloverAt(now(), tz),
        canEdit: canWrite(session),
        alertCount: items.filter((i) => isAlert(i.status)).length,
        items,
      });
    }

    if (tripsRoute) {
      const url = new URL(req.url ?? "/", "http://localhost");
      return tripRoute({ req, res, cookie, session, fresh, send, query: url.searchParams }, method, {
        deviceTrips, tripById, tripRemitos, tripClose, remitoById, remitoFiles, remitoFile, tripStops, tripStopsOrder, tripStop, tripsList: tripsList || null, geofences: geofences || null,
      });
    }

    if (deviceDocs) {
      const deviceId = parseId(deviceDocs[1]!);
      if (!(await user.canSeeDevice(cookie, deviceId, fresh))) throw NOT_FOUND;
      if (method === "GET") {
        const docs = store.listByDevice(deviceId).sort((a, b) => DOC_TYPE_ORDER.indexOf(a.type) - DOC_TYPE_ORDER.indexOf(b.type));
        const present = new Set(docs.map((x) => x.type));
        return send(200, {
          asOf: today,
          nextRolloverAt: nextRolloverAt(now(), tz),
          canEdit: canWrite(session),
          documents: docs.map((x) => docView(x, today)),
          missingTypes: DOC_TYPE_ORDER.filter((t) => !present.has(t)),
        });
      }
      const body = await readJson(req);
      if (!isObject(body)) throw new HttpError(400, "invalid_body");
      const fields = parseFields(body, ["type"]);
      if (!isDocType(body.type)) throw new HttpError(400, "invalid_type");
      const doc = createDoc(deviceId, body.type, fields, session);
      return send(201, docView(doc, today));
    }

    if (docFile) return fileRoute(req, res, method, parseId(docFile[1]!), cookie, session, today, fresh, send);

    // PATCH / DELETE /documents/:id
    const id = parseId(docById![1]!);
    // DELETE sees orphan rows too (type no longer configured) so they can be cleaned up; PATCH treats them as absent.
    const deviceId = method === "DELETE" ? store.deviceIdOf(id) : (store.get(id)?.deviceId ?? null);
    // Same answer for a missing document and for one on a device the caller cannot see, so ids cannot be probed.
    if (deviceId === null || !(await user.canSeeDevice(cookie, deviceId, fresh))) throw NOT_FOUND;
    if (method === "DELETE") {
      const removed = store.remove(id);
      if (!removed) throw NOT_FOUND;
      if (removed.file) await dropFile(removed.file.id, id);
      log("info", "docs.document.deleted", { documentId: id, deviceId, userId: session.id });
      return send(204, null);
    }
    const body = await readJson(req);
    if (!isObject(body) || Object.keys(body).length === 0) throw new HttpError(400, "invalid_body");
    const updated = store.update(id, parseFields(body, []), session.id, now());
    if (!updated) throw NOT_FOUND;
    return send(200, docView(updated, today));
  }

  /** 404 unless the device exists in our data and the caller can see it; same answer for both so ids cannot be probed. */
  async function assertVisible(cookie: string, deviceId: number | null, fresh: { fresh: boolean }): Promise<number> {
    if (deviceId === null || !(await user.canSeeDevice(cookie, deviceId, fresh))) throw NOT_FOUND;
    return deviceId;
  }

  /** Strict id, then the same 404 for a missing trip and for one on a device the caller cannot see. */
  async function resolveTrip(ctx: TripCtx, rawId: string, fresh = ctx.fresh): Promise<{ id: number; deviceId: number }> {
    const id = parseId(rawId);
    return { id, deviceId: await assertVisible(ctx.cookie, store.trips.deviceIdOf(id), fresh) };
  }

  /** Same as `resolveTrip`, for a remito (visibility follows its trip's device). */
  async function resolveRemito(ctx: TripCtx, rawId: string): Promise<{ id: number; deviceId: number }> {
    const id = parseId(rawId);
    return { id, deviceId: await assertVisible(ctx.cookie, store.trips.deviceIdOfRemito(id), ctx.fresh) };
  }

  /** Best-effort removal of remito files after their rows are gone; a failure only leaves an orphan for the startup sweep. */
  async function dropRemitoFiles(fileIds: string[], ctx: { tripId?: number; remitoId?: number }): Promise<void> {
    for (const fileId of fileIds) {
      try {
        await files.remove(fileId);
      } catch (error) {
        log("warn", "docs.remito_file.remove_failed", { ...ctx, fileId, error });
      }
    }
  }

  /** What every trip/remito handler needs; session, readonly and CSRF were already checked by `route`. */
  interface TripCtx {
    req: IncomingMessage;
    res: ServerResponse;
    cookie: string;
    session: UserSession;
    fresh: { fresh: boolean };
    send: Send;
    query: URLSearchParams;
  }

  interface TripMatches {
    deviceTrips: RegExpExecArray | null;
    tripById: RegExpExecArray | null;
    tripRemitos: RegExpExecArray | null;
    tripClose: RegExpExecArray | null;
    remitoById: RegExpExecArray | null;
    remitoFiles: RegExpExecArray | null;
    remitoFile: RegExpExecArray | null;
    tripStops: RegExpExecArray | null;
    tripStopsOrder: RegExpExecArray | null;
    tripStop: RegExpExecArray | null;
    tripsList: true | null;
    geofences: true | null;
  }

  /** Explicit method dispatch: a method a route does not list is a 404, never a fall-through into another handler. */
  function tripRoute(ctx: TripCtx, method: string, m: TripMatches): Promise<void> {
    if (m.deviceTrips) {
      if (method === "GET") return listTrips(ctx, m.deviceTrips[1]!);
      if (method === "POST") return openTrip(ctx, m.deviceTrips[1]!);
    } else if (m.tripById) {
      if (method === "GET") return getTrip(ctx, m.tripById[1]!);
      if (method === "PATCH") return patchTrip(ctx, m.tripById[1]!);
      if (method === "DELETE") return deleteTrip(ctx, m.tripById[1]!);
    } else if (m.tripRemitos) {
      if (method === "POST") return addRemito(ctx, m.tripRemitos[1]!);
    } else if (m.tripClose) {
      if (method === "POST") return closeTrip(ctx, m.tripClose[1]!);
    } else if (m.remitoById) {
      if (method === "PATCH") return patchRemito(ctx, m.remitoById[1]!);
      if (method === "DELETE") return deleteRemito(ctx, m.remitoById[1]!);
    } else if (m.remitoFiles) {
      if (method === "POST") return uploadRemitoFile(ctx, m.remitoFiles[1]!);
    } else if (m.remitoFile) {
      if (method === "GET") return downloadRemitoFile(ctx, m.remitoFile[1]!, m.remitoFile[2]!);
      if (method === "DELETE") return deleteRemitoFile(ctx, m.remitoFile[1]!, m.remitoFile[2]!);
    } else if (m.tripStops) {
      if (method === "POST") return addTripStop(ctx, m.tripStops[1]!);
    } else if (m.tripStopsOrder) {
      if (method === "PUT") return reorderTripStops(ctx, m.tripStopsOrder[1]!);
    } else if (m.tripStop) {
      if (method === "DELETE") return removeTripStop(ctx, m.tripStop[1]!, m.tripStop[2]!);
    } else if (m.tripsList) {
      if (method === "GET") return listAllTrips(ctx);
    } else if (m.geofences) {
      if (method === "GET") return listGeofences(ctx);
    }
    throw NOT_FOUND;
  }

  async function listTrips(ctx: TripCtx, rawDeviceId: string): Promise<void> {
    const deviceId = parseId(rawDeviceId);
    await assertVisible(ctx.cookie, deviceId, ctx.fresh);
    ctx.send(200, { canEdit: canWrite(ctx.session), trips: store.trips.list(deviceId) });
  }

  async function openTrip(ctx: TripCtx, rawDeviceId: string): Promise<void> {
    const deviceId = parseId(rawDeviceId);
    await assertVisible(ctx.cookie, deviceId, ctx.fresh);
    const raw = (await readJson(ctx.req)) ?? {};
    const body = must(parseOpenTrip(raw, now()));
    const ids = parseStopIds(isObject(raw) ? raw.stops : undefined);
    if (ids === null) throw new HttpError(400, "invalid_stop");
    if (ids.length > MAX_STOPS) throw new TooManyStopsError();
    const stops = ids.length ? await freezeGeofences(ctx, ids) : [];
    const trip = store.trips.open({ deviceId, startedAt: body.startedAt, notes: body.notes, userId: ctx.session.id, stops }, now());
    log("info", "docs.trip.opened", { tripId: trip.id, deviceId, userId: ctx.session.id, stops: stops.length });
    const warnings = unsupportedWarnings(stops);
    ctx.send(201, warnings.length ? { ...trip, warnings } : trip);
  }

  /** What a stop is frozen from: the geofence as the caller sees it in Traccar right now (never trusting the client). */
  const toStopInput = (g: { id: number; name: string; area: string }): StopInput => ({ geofenceId: g.id, name: g.name, area: g.area, shape: classifyArea(g.area) });
  const unsupportedWarnings = (stops: readonly StopInput[]): string[] => (stops.some((s) => s.shape === null) ? ["unsupported_geometry"] : []);

  /** The geofences behind `ids`, in that order, read fresh with the caller's cookie. Any one they cannot see is `unknown_geofence`. */
  async function freezeGeofences(ctx: TripCtx, ids: number[]): Promise<StopInput[]> {
    const visible = new Map((await user.visibleGeofences(ctx.cookie, { fresh: true })).map((g) => [g.id, g]));
    return ids.map((id) => {
      const g = visible.get(id);
      if (!g) throw new HttpError(400, "unknown_geofence");
      return toStopInput(g);
    });
  }

  /** GET /geofences: the caller's visible geofences with a flag for the shapes close cannot evaluate. The WKT stays server-side. */
  async function listGeofences(ctx: TripCtx): Promise<void> {
    const list = await user.visibleGeofences(ctx.cookie);
    ctx.send(200, {
      geofences: list.map((g) => {
        const shape = classifyArea(g.area);
        return shape ? { id: g.id, name: g.name, shape, supported: true } : { id: g.id, name: g.name, shape: null, supported: false, reason: "unsupported_geometry" };
      }),
    });
  }

  async function addTripStop(ctx: TripCtx, rawTripId: string): Promise<void> {
    const { id: tripId } = await resolveTrip(ctx, rawTripId);
    const geofenceId = parseStopBody(await readJson(ctx.req));
    if (geofenceId === null) throw new HttpError(400, "invalid_stop");
    refuseWhileClosing(tripId);
    const g = await user.geofence(ctx.cookie, geofenceId, { fresh: true });
    if (!g) throw new HttpError(400, "unknown_geofence");
    const input = toStopInput(g);
    // The geofence read above awaited: look again right before the write, which is synchronous.
    refuseWhileClosing(tripId);
    const stop = store.trips.addStop(tripId, input, ctx.session.id, now());
    if (!stop) throw NOT_FOUND;
    log("info", "docs.trip_stop.added", { tripId, stopId: stop.id, geofenceId, userId: ctx.session.id });
    ctx.send(201, { stop, warnings: unsupportedWarnings([input]) });
  }

  async function removeTripStop(ctx: TripCtx, rawTripId: string, rawStopId: string): Promise<void> {
    const { id: tripId } = await resolveTrip(ctx, rawTripId);
    const stopId = parseId(rawStopId);
    refuseWhileClosing(tripId);
    if (!store.trips.removeStop(tripId, stopId)) throw NOT_FOUND;
    log("info", "docs.trip_stop.removed", { tripId, stopId, userId: ctx.session.id });
    ctx.send(204, null);
  }

  async function reorderTripStops(ctx: TripCtx, rawTripId: string): Promise<void> {
    const { id: tripId } = await resolveTrip(ctx, rawTripId);
    const order = parseStopOrder(await readJson(ctx.req));
    if (order === null) throw new HttpError(400, "invalid_order");
    refuseWhileClosing(tripId);
    const stops = store.trips.reorderStops(tripId, order);
    if (!stops) throw NOT_FOUND;
    ctx.send(200, { stops });
  }

  /**
   * GET /trips: trips across the caller's visible devices. The device list ALWAYS comes from Traccar visibility (never an
   * admin flag, never "all devices"): `deviceIds` in the query can only narrow it.
   */
  async function listAllTrips(ctx: TripCtx): Promise<void> {
    const query = must(parseTripListQuery(ctx.query));
    const visible = await user.visibleDevices(ctx.cookie, { fresh: true });
    const names = new Map(visible.map((d) => [d.id, d.name]));
    const wanted = query.deviceIds ? query.deviceIds.filter((id) => names.has(id)) : [...names.keys()];
    const { trips, truncated } = store.trips.listTrips({ status: query.status, deviceIds: wanted, from: query.from, to: query.to });
    ctx.send(200, { trips: trips.map((t) => ({ ...t, deviceName: names.get(t.deviceId) ?? "" })), truncated });
  }

  async function getTrip(ctx: TripCtx, rawId: string): Promise<void> {
    // The trip carries position-derived verdicts: always re-verify access with Traccar, as for file downloads.
    const { id } = await resolveTrip(ctx, rawId, { fresh: true });
    const trip = store.trips.get(id);
    if (!trip) throw NOT_FOUND;
    // Additive: progress written by the worker's stop phase, read from saved state only (no Traccar call here).
    ctx.send(200, { canEdit: canWrite(ctx.session), trip: { ...trip, stopProgress: store.trips.stopProgressOf(trip) } });
  }

  async function patchTrip(ctx: TripCtx, rawId: string): Promise<void> {
    const { id } = await resolveTrip(ctx, rawId);
    const { notes } = must(parseNotesPatch(await readJson(ctx.req)));
    const trip = store.trips.patchNotes(id, notes, ctx.session.id, now());
    if (!trip) throw NOT_FOUND;
    ctx.send(200, trip);
  }

  async function deleteTrip(ctx: TripCtx, rawId: string): Promise<void> {
    const { id, deviceId } = await resolveTrip(ctx, rawId);
    const removed = store.trips.remove(id);
    if (!removed) throw NOT_FOUND;
    await dropRemitoFiles(removed.fileIds, { tripId: id });
    log("info", "docs.trip.deleted", { tripId: id, deviceId, userId: ctx.session.id });
    ctx.send(204, null);
  }

  async function addRemito(ctx: TripCtx, rawTripId: string): Promise<void> {
    const { id: tripId } = await resolveTrip(ctx, rawTripId);
    const raw = await readJson(ctx.req, MAX_REMITO_BODY_BYTES);
    const link = parseStopLink(raw);
    if (!link.ok) throw new HttpError(400, "invalid_stop");
    const input = must(parseRemito(raw));
    // Creating a remito AT a stop is a link write; trip-level remitos are not.
    if (link.value !== null) refuseWhileClosing(tripId);
    const remito = store.trips.addRemito(tripId, { ...input, stopId: link.value }, ctx.session.id, now());
    if (!remito) throw NOT_FOUND;
    log("info", "docs.remito.created", { tripId, remitoId: remito.id, userId: ctx.session.id });
    ctx.send(201, remito);
  }

  /**
   * POST /trips/:id/close. Logs the attempt, its duration and its outcome (success or any failure path) and answers.
   * The work itself is in `runClose`.
   */
  async function closeTrip(ctx: TripCtx, rawId: string): Promise<void> {
    const { id, deviceId } = await resolveTrip(ctx, rawId);
    const startedAt = performance.now();
    const durationMs = () => Math.round(performance.now() - startedAt);
    const base = { tripId: id, userId: ctx.session.id };
    log("info", "docs.trip.close_started", { ...base, deviceId });
    try {
      const done = await runClose(ctx, id, deviceId);
      if (done === "client_gone") {
        // Nobody is left to answer; nothing was written.
        log("warn", "docs.trip.close_failed", { ...base, kind: "aborted", status: STATUS_CLIENT_CLOSED, durationMs: durationMs() });
        return;
      }
      log("info", "docs.trip.closed", { ...base, deviceId, durationMs: durationMs(), windows: done.windows, buckets: done.buckets, verdict: done.trip.verdict, stops: done.stops });
      ctx.send(200, done.trip);
    } catch (err) {
      const failure = closeFailure(err);
      log(failure.status >= 500 && failure.kind === "internal" ? "error" : "warn", "docs.trip.close_failed", { ...base, ...failure, durationMs: durationMs() });
      throw err;
    }
  }

  /**
   * Step 1 (async): read the positions with the caller's cookie and fold them; any reader error leaves the trip
   * untouched. Step 2 (sync, one transaction): re-check the trip is open, read its CURRENT lines and write the frozen
   * result, re-evaluating only if the lines changed since they were read here.
   */
  async function runClose(ctx: TripCtx, id: number, deviceId: number): Promise<{ trip: Trip; windows: number; buckets: number; stops: Record<StopStatus, number> } | "client_gone"> {
    const trips = store.trips;
    const head = trips.get(id);
    if (!head) throw NOT_FOUND;
    if (head.closedAt !== null) throw new TripClosedError();
    const preLines = head.remitos.flatMap((r) => r.lines);
    // The plan the close evaluates. It is re-read inside the write transaction and the close is refused if it moved.
    const plan = { stops: trips.listStops(id), links: trips.remitoLinks(id) };
    const planned: PlannedStop[] = plan.stops.map((s) => {
      const parsed = parseWkt(s.area);
      return { id: s.id, position: s.position, area: parsed.ok ? parsed.area : null };
    });
    const { endedAt } = must(parseClose(await readJson(ctx.req), head.startedAt, now()));
    if (!deps.positions) throw new UpstreamError("positions reader not configured");

    // One read per trip and a global cap: each holds Traccar sockets for up to the positions budget.
    if (closing.has(id)) throw new HttpError(409, "close_in_progress");
    if (closing.size >= maxCloses) throw new HttpError(503, "close_busy");
    closing.add(id);
    // The read is abandoned when the client goes away before the answer is written (the proxy gave up, the tab closed).
    const gone = new AbortController();
    const onClose = () => {
      if (!ctx.res.writableFinished) gone.abort();
    };
    ctx.res.once("close", onClose);
    if (ctx.res.destroyed) onClose(); // it went away while the body was being read; "close" already fired
    let closed: Trip | null;
    let summary: TripSummary;
    let counts: Record<StopStatus, number>;
    try {
      let finished: ReturnType<typeof finishAccumulator>;
      let stopsFinished: ReturnType<typeof evaluateStops>;
      try {
        // One pass over the positions feeds both accumulators; they share admitWindow, so both see the same fixes.
        const initial = { trip: initAccumulator(head.startedAt, endedAt), stops: initStops(planned, head.startedAt, endedAt, deps.stopMinDwellMs === undefined ? {} : { minDwellMs: deps.stopMinDwellMs }) };
        type Fold = typeof initial;
        const fold = (acc: Fold, window: readonly PositionInput[]): Fold => ({ trip: foldWindow(acc.trip, window), stops: foldStops(acc.stops, window) });
        const acc = await deps.positions.readTrip(ctx.cookie, deviceId, head.startedAt, endedAt, initial, fold, gone.signal);
        finished = finishAccumulator(acc.trip);
        stopsFinished = evaluateStops(acc.stops, finished.segments);
      } catch (err) {
        if (err instanceof PositionsError && err.kind === "aborted") return "client_gone";
        throw err;
      }
      summary = finished.summary;
      const section = buildStopsSection(stopsFinished, plan.stops, plan.links);
      counts = { visited: 0, not_visited: 0, insufficient_data: 0, unsupported_geometry: 0 };
      for (const item of section.items) counts[item.status]++;
      // Heavy work (evaluation, summary serialization) happens here; the transaction only re-checks lines and plan.
      closed = trips.close(id, ctx.session.id, closeBuilder(finished, endedAt, preLines, section), plan);
    } finally {
      ctx.res.off("close", onClose);
      closing.delete(id);
    }
    if (!closed) throw NOT_FOUND;
    return { trip: closed, windows: windowCount(Date.parse(head.startedAt), Date.parse(endedAt)), buckets: summary.temp.buckets.length, stops: counts };
  }

  async function patchRemito(ctx: TripCtx, rawId: string): Promise<void> {
    const { id } = await resolveRemito(ctx, rawId);
    const raw = await readJson(ctx.req, MAX_REMITO_BODY_BYTES);
    const link = parseStopLink(raw);
    if (!link.ok) throw new HttpError(400, "invalid_stop");
    // `stopId` alone is a valid patch; any other key goes through the regular validator, which still rejects an empty one.
    const { stopId: _link, ...rest } = isObject(raw) ? raw : ({} as Record<string, unknown>);
    const others = isObject(raw) ? rest : raw;
    const patch = link.present && Object.keys(rest).length === 0 ? {} : must(parseRemitoPatch(others));
    // Any stopId in the patch (including null) rewrites the link an in-flight close may already have evaluated.
    if (link.present) {
      const tripId = store.trips.getRemito(id)?.tripId;
      if (tripId !== undefined) refuseWhileClosing(tripId);
    }
    const remito = store.trips.updateRemito(id, link.present ? { ...patch, stopId: link.value } : patch, ctx.session.id, now());
    if (!remito) throw NOT_FOUND;
    ctx.send(200, remito);
  }

  async function deleteRemito(ctx: TripCtx, rawId: string): Promise<void> {
    const { id } = await resolveRemito(ctx, rawId);
    // Deleting a linked remito changes the remito-stop links an in-flight close has already evaluated.
    const tripId = store.trips.getRemito(id)?.tripId;
    if (tripId !== undefined && store.trips.remitoLinks(tripId).some((l) => l.remitoId === id)) refuseWhileClosing(tripId);
    const removed = store.trips.removeRemito(id);
    if (!removed) throw NOT_FOUND;
    await dropRemitoFiles(removed.fileIds, { remitoId: id });
    log("info", "docs.remito.deleted", { remitoId: id, userId: ctx.session.id });
    ctx.send(204, null);
  }

  /** POST /remitos/:id/files. The cap and the closed state are checked before any byte is written, and again at commit. */
  async function uploadRemitoFile(ctx: TripCtx, rawId: string): Promise<void> {
    const { id: remitoId, deviceId } = await resolveRemito(ctx, rawId);
    if (!store.trips.checkAttachable(remitoId)) throw NOT_FOUND;
    const { mime, name, stored } = await acceptUpload(ctx.req);
    let file: RemitoFile | null;
    try {
      file = store.trips.addFile(remitoId, { id: stored.id, name, mime, size: stored.size }, ctx.session.id, now());
    } catch (err) {
      // A duplicate id means another row owns that file: deleting it here would destroy a proof that is still referenced.
      if (err instanceof DuplicateFileError) log("error", "docs.remito_file.duplicate_id", { remitoId, fileId: stored.id });
      else await dropRemitoFiles([stored.id], { remitoId });
      throw err;
    }
    if (!file) {
      await dropRemitoFiles([stored.id], { remitoId });
      throw NOT_FOUND;
    }
    log("info", "docs.remito_file.uploaded", { remitoId, deviceId, mime, size: stored.size, userId: ctx.session.id });
    ctx.send(201, file);
  }

  /** GET /remitos/:id/files/:fileId. Allowed on a closed trip: the proof must stay readable. */
  async function downloadRemitoFile(ctx: TripCtx, rawId: string, fileId: string): Promise<void> {
    const { id: remitoId } = await resolveRemito(ctx, rawId);
    const file = store.trips.getFile(remitoId, fileId);
    if (!file) throw NOT_FOUND;
    const opened = await files.openRead(file.id);
    if (!opened) {
      if (store.trips.getFile(remitoId, fileId)) log("error", "docs.remito_file.missing_on_disk", { remitoId, fileId });
      else log("warn", "docs.remito_file.gone_during_download", { remitoId, fileId });
      throw NOT_FOUND;
    }
    return sendFile(ctx.req, ctx.res, file, opened, { remitoId, fileId });
  }

  /** DELETE /remitos/:id/files/:fileId: the row first, the bytes after the commit. */
  async function deleteRemitoFile(ctx: TripCtx, rawId: string, fileId: string): Promise<void> {
    const { id: remitoId } = await resolveRemito(ctx, rawId);
    const removed = store.trips.removeFile(remitoId, fileId);
    if (!removed) throw NOT_FOUND;
    await dropRemitoFiles([removed], { remitoId });
    log("info", "docs.remito_file.deleted", { remitoId, fileId, userId: ctx.session.id });
    ctx.send(204, null);
  }

  /** Best-effort removal of a file no row points at any more; a failure only leaves an orphan for the next startup sweep. */
  async function dropFile(fileId: string, documentId: number): Promise<void> {
    try {
      await files.remove(fileId);
    } catch (error) {
      log("warn", "docs.file.remove_failed", { documentId, fileId, error });
    }
  }

  /**
   * Validates the upload headers, applies admission (bounded concurrency, free-space floor) and streams the body to disk.
   * Shared by document and remito uploads, so both enforce the same type, size and concurrency rules. The caller owns the
   * stored file from here on and must drop it if it ends up unreferenced.
   */
  async function acceptUpload(req: IncomingMessage): Promise<{ mime: FileMime; name: string; stored: { id: string; size: number } }> {
    const mime = isFileMime(firstHeader(req.headers["content-type"]))!;
    const declared = firstHeader(req.headers["content-length"]);
    if (declared !== undefined && /^\d+$/.test(declared)) {
      if (Number(declared) > MAX_FILE_BYTES) throw new HttpError(413, "file_too_large");
      if (Number(declared) === 0) throw new HttpError(400, "empty_file");
    }
    let name: string;
    try {
      name = parseFileName(firstHeader(req.headers["x-file-name"]), mime);
    } catch (err) {
      if (err instanceof FileNameError) throw new HttpError(400, "invalid_file_name");
      throw err;
    }

    // Admission: bounded concurrency and a free-space floor, so uploads cannot exhaust memory, sockets or the disk.
    if (uploading >= maxUploads) throw new UploadError(503, "busy");
    uploading++;
    let stored: { id: string; size: number };
    try {
      if ((await files.freeBytes()) < minFreeBytes) {
        log("error", "docs.upload.low_disk", { minFreeBytes });
        throw new UploadError(507, "insufficient_storage");
      }
      stored = await files.receive(req, mime);
    } finally {
      uploading--;
    }
    return { mime, name, stored };
  }

  /** GET / PUT / DELETE /documents/:id/file. Session, readonly and CSRF were already checked by the caller. */
  async function fileRoute(
    req: IncomingMessage,
    res: ServerResponse,
    method: string,
    id: number,
    cookie: string,
    session: UserSession,
    today: string,
    fresh: { fresh: boolean },
    send: Send,
  ): Promise<void> {
    const doc = store.get(id);
    if (!doc || !(await user.canSeeDevice(cookie, doc.deviceId, fresh))) throw NOT_FOUND;

    if (method === "GET") return download(req, res, doc);

    if (method === "DELETE") {
      const old = store.clearFile(id, session.id, now());
      if (!old) throw NOT_FOUND;
      await dropFile(old, id);
      log("info", "docs.file.deleted", { documentId: id, deviceId: doc.deviceId, userId: session.id });
      return send(204, null);
    }

    const { mime, name, stored } = await acceptUpload(req);
    let result: { replaced: string | null } | null;
    try {
      result = store.setFile(id, { id: stored.id, name, mime, size: stored.size }, session.id, now());
    } catch (err) {
      await dropFile(stored.id, id);
      throw err;
    }
    if (!result) {
      await dropFile(stored.id, id);
      throw NOT_FOUND;
    }
    if (result.replaced) await dropFile(result.replaced, id);
    log("info", "docs.file.uploaded", { documentId: id, deviceId: doc.deviceId, mime, size: stored.size, userId: session.id });
    return send(200, docView(store.get(id)!, today));
  }

  async function download(req: IncomingMessage, res: ServerResponse, doc: DocRow): Promise<void> {
    if (!doc.file) throw NOT_FOUND;
    let file = doc.file;
    let opened = await files.openRead(file.id);
    if (!opened) {
      // A concurrent replace or delete removes the old file right after committing; look at the row once more.
      const current = store.get(doc.id)?.file ?? null;
      if (!current || current.id === file.id) {
        if (current) log("error", "docs.file.missing_on_disk", { documentId: doc.id, fileId: file.id });
        else log("warn", "docs.file.gone_during_download", { documentId: doc.id, fileId: file.id });
        throw NOT_FOUND;
      }
      file = current;
      opened = await files.openRead(file.id);
      if (!opened) {
        log("warn", "docs.file.gone_during_download", { documentId: doc.id, fileId: file.id });
        throw NOT_FOUND;
      }
    }
    return sendFile(req, res, file, opened, { documentId: doc.id });
  }

  /** Streams an opened stored file with the hardened download headers. Shared by document and remito downloads. */
  async function sendFile(
    req: IncomingMessage,
    res: ServerResponse,
    file: { mime: string; name: string },
    opened: { stream: Readable; size: number },
    logCtx: Record<string, unknown>,
  ): Promise<void> {
    const attachment = new URL(req.url ?? "/", "http://localhost").searchParams.get("download") === "1";
    res.writeHead(200, {
      "content-type": file.mime,
      "content-length": opened.size,
      "content-disposition": contentDisposition(attachment ? "attachment" : "inline", file.name),
      "x-content-type-options": "nosniff",
      "cache-control": "private, no-store",
      "cross-origin-resource-policy": "same-origin",
      // No `sandbox`: it blocks Chrome's built-in PDF viewer. Scripts, frames, objects and connections stay denied, and only this site may frame it.
      "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'self'",
    });
    try {
      await pipeline(opened.stream, res);
    } catch (error) {
      // Headers are already out; all that is left is to drop the connection.
      log("warn", "docs.file.stream_failed", { ...logCtx, error });
      res.destroy();
    }
  }

  function createDoc(deviceId: number, type: DocType, fields: DocFields, session: UserSession): DocRow {
    const doc = store.create({ ...fields, deviceId, type, userId: session.id }, now());
    log("info", "docs.document.created", { documentId: doc.id, deviceId, type, userId: session.id });
    return doc;
  }

  const server = createServer(async (req, res) => {
    const send: Send = (status, body) => {
      if (status === 204) {
        res.writeHead(204, { "cache-control": "no-store" });
        return res.end();
      }
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    // Uploads may be slow; every other request must arrive within the short limit (the server-level timeout is the long one).
    const isUpload = isUploadRequest(req.method, req.url ?? "");
    if (!isUpload) {
      const timer = setTimeout(() => {
        if (!req.complete) req.destroy();
      }, requestMs);
      timer.unref();
      res.once("close", () => clearTimeout(timer));
    }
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
        return send(200, { status: "ok", db: "ok" });
      }
      if (!path.startsWith(`${PREFIX}/`)) return send(404, { error: "not_found" });
      await route(req, res, path, send);
    } catch (err) {
      if (err instanceof HttpError) {
        // The unread rest of an oversized body is being discarded; do not reuse the connection afterwards.
        if (err.status === 413) res.setHeader("connection", "close");
        return send(err.status, { error: err.code });
      }
      if (err instanceof UploadError) {
        // The rest of the body may still be arriving; do not reuse the connection afterwards.
        res.setHeader("connection", "close");
        return send(err.status, { error: err.code });
      }
      if (err instanceof PositionsError) {
        const answer = positionsAnswer(err.kind);
        return send(answer.status, answer.body);
      }
      if (err instanceof FieldErrors) return send(err.status, { errors: err.errors });
      if (err instanceof TripOpenExistsError) return send(409, { error: "trip_open_exists" });
      if (err instanceof TripClosedError) return send(409, { error: "trip_closed" });
      if (err instanceof StopsChangedError) return send(409, { error: "stops_changed" });
      if (err instanceof StopDuplicateError) return send(409, { error: "stop_duplicate" });
      if (err instanceof TooManyStopsError) return send(409, { error: "too_many_stops" });
      if (err instanceof StopHasRemitosError) return send(409, { error: "stop_has_remitos" });
      if (err instanceof InvalidStopError) return send(400, { error: "invalid_stop" });
      if (err instanceof InvalidOrderError) return send(400, { error: "invalid_order" });
      if (err instanceof TooManyFilesError) return send(409, { error: "too_many_files" });
      if (err instanceof TripValidationError) return send(400, { error: err.code });
      if (err instanceof ValidationError) return send(400, { error: err.code });
      if (err instanceof DuplicateTypeError) return send(409, { error: "duplicate_type" });
      if (err instanceof UpstreamError) return send(503, { error: "traccar_unavailable" });
      log("error", "docs.request.failed", { error: err });
      send(500, { error: "internal" });
    }
  });
  server.requestTimeout = uploadMs;
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  return server;
}
