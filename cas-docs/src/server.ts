import { createServer, type IncomingMessage, type Server } from "node:http";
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
import { localDate } from "./localdate";
import { log as defaultLog, type LogFn } from "./log";
import { UpstreamError, type UserSession, type UserTraccar } from "./session";
import { DuplicateTypeError, ValidationError, type DocFields, type DocRow, type DocsStore } from "./store";

export interface AppDeps {
  store: DocsStore;
  /** Calls made with the USER's cookie (session and device access). */
  user: UserTraccar;
  /** Public site URL; browsers must send an Origin/Referer that matches it on writes. */
  publicUrl: string;
  /** IANA zone that defines a "day". */
  tz: string;
  now?: () => Date;
  log?: LogFn;
}

export const PREFIX = "/docs-api";
const MAX_BODY_BYTES = 8 * 1024;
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

type Send = (status: number, body: unknown) => void;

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
  const { store, user, tz } = deps;
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? defaultLog;
  const publicOrigin = new URL(deps.publicUrl).origin;
  const NOT_FOUND = new HttpError(404, "not_found");

  /** CSRF: writes must be JSON (not sendable by a plain cross-site form) and same-origin by Origin, else Referer. */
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
    // Browsers always send Origin on POST/PATCH/DELETE fetches; a write with neither header is not a browser of ours.
    if (from === undefined || from !== publicOrigin) throw new HttpError(403, "forbidden_origin");
    if (method !== "DELETE" && !/^application\/json\s*(;|$)/i.test(firstHeader(req.headers["content-type"]) ?? "")) {
      throw new HttpError(415, "content_type");
    }
  }

  async function route(req: IncomingMessage, path: string, send: Send): Promise<void> {
    const method = req.method ?? "GET";
    const rest = path.slice(PREFIX.length);
    const deviceDocs = /^\/devices\/([^/]+)\/documents$/.exec(rest);
    const docById = /^\/documents\/([^/]+)$/.exec(rest);
    const known =
      (deviceDocs && (method === "POST" || method === "GET")) ||
      (docById && (method === "PATCH" || method === "DELETE")) ||
      (rest === "/expiries" && method === "GET");
    if (!known) return send(404, { error: "not_found" });

    const write = method !== "GET";
    if (write) assertSameOrigin(req, method);

    const cookie = firstHeader(req.headers.cookie);
    // Writes never trust the cache: a revoked session, a readonly flip or a lost device apply at once.
    const fresh = { fresh: write };
    const session = await user.session(cookie, fresh);
    if (!session || !cookie) return send(401, { error: "unauthorized" });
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

    // PATCH / DELETE /documents/:id
    const id = parseId(docById![1]!);
    // DELETE sees orphan rows too (type no longer configured) so they can be cleaned up; PATCH treats them as absent.
    const deviceId = method === "DELETE" ? store.deviceIdOf(id) : (store.get(id)?.deviceId ?? null);
    // Same answer for a missing document and for one on a device the caller cannot see, so ids cannot be probed.
    if (deviceId === null || !(await user.canSeeDevice(cookie, deviceId, fresh))) throw NOT_FOUND;
    if (method === "DELETE") {
      if (!store.remove(id)) throw NOT_FOUND;
      log("info", "docs.document.deleted", { documentId: id, deviceId, userId: session.id });
      return send(204, null);
    }
    const body = await readJson(req);
    if (!isObject(body) || Object.keys(body).length === 0) throw new HttpError(400, "invalid_body");
    const updated = store.update(id, parseFields(body, []), session.id, now());
    if (!updated) throw NOT_FOUND;
    return send(200, docView(updated, today));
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
      await route(req, path, send);
    } catch (err) {
      if (err instanceof HttpError) {
        // The unread rest of an oversized body is being discarded; do not reuse the connection afterwards.
        if (err.status === 413) res.setHeader("connection", "close");
        return send(err.status, { error: err.code });
      }
      if (err instanceof ValidationError) return send(400, { error: err.code });
      if (err instanceof DuplicateTypeError) return send(409, { error: "duplicate_type" });
      if (err instanceof UpstreamError) return send(503, { error: "traccar_unavailable" });
      log("error", "docs.request.failed", { error: err });
      send(500, { error: "internal" });
    }
  });
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  return server;
}
