import { LIMITS, type LineInput, type RemitoInput, type RemitoPatch } from "./trips-store";
import { TEMP_HIGH, TEMP_LOW } from "./tripsnapshot";

// Pure request-body validation. It returns typed field errors for a 400 answer; it knows nothing about HTTP.

export const MAX_LINES = 100;
/** Generous upper bound for a line quantity (units as the user states them). */
export const MAX_QUANTITY = 1_000_000;
const MAX_PAST_START_MS = 72 * 3_600_000;
const MAX_TRIP_MS = 7 * 24 * 3_600_000;
/** Tolerated device/server clock skew for "not in the future". */
const SKEW_MS = 60_000;

export type FieldCode =
  | "invalid_body" | "invalid_type" | "required" | "too_long" | "trip_too_long" | "invalid_date" | "in_future" | "too_old" | "before_start"
  | "invalid_quantity" | "pair_required" | "out_of_range" | "invalid_range" | "too_many_lines" | "empty_patch" | "invalid_status" | "invalid_ids" | "range_required";

export interface FieldError {
  code: FieldCode;
  /** Dotted/indexed path such as `lines[2].quantity`; empty for the whole body. */
  field: string;
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; errors: FieldError[] };

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const done = <T>(value: T, errors: FieldError[]): Parsed<T> => (errors.length ? { ok: false, errors } : { ok: true, value });
const fail = (code: FieldCode, field: string): Parsed<never> => ({ ok: false, errors: [{ code, field }] });

/** Trimmed text bounded by the store limits; blank becomes null unless required. Pushes at most one error. */
function text(body: Record<string, unknown>, key: string, limit: number, field: string, errors: FieldError[], required = false): string | null {
  const raw = body[key];
  if (raw !== undefined && raw !== null && typeof raw !== "string") {
    errors.push({ code: "invalid_type", field });
    return null;
  }
  const v = (raw ?? "").trim();
  if (v === "") {
    if (required) errors.push({ code: "required", field });
    return null;
  }
  if ([...v].length > limit) {
    errors.push({ code: "too_long", field });
    return null;
  }
  return v;
}

function timestamp(raw: unknown): number | null {
  if (typeof raw !== "string" || !ISO.test(raw)) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

export function parseOpenTrip(body: unknown, now: Date): Parsed<{ startedAt: string; notes: string | null }> {
  if (!isObject(body)) return fail("invalid_body", "");
  const errors: FieldError[] = [];
  let startMs = now.getTime();
  if (body.startedAt !== undefined) {
    const ms = timestamp(body.startedAt);
    if (ms === null) errors.push({ code: "invalid_date", field: "startedAt" });
    else if (ms > now.getTime() + SKEW_MS) errors.push({ code: "in_future", field: "startedAt" });
    else if (ms < now.getTime() - MAX_PAST_START_MS) errors.push({ code: "too_old", field: "startedAt" });
    else startMs = Math.min(ms, now.getTime());
  }
  const notes = text(body, "notes", LIMITS.notes, "notes", errors);
  return done({ startedAt: new Date(startMs).toISOString(), notes }, errors);
}

export function parseNotesPatch(body: unknown): Parsed<{ notes: string | null }> {
  if (!isObject(body)) return fail("invalid_body", "");
  if (!("notes" in body)) return fail("required", "notes");
  const errors: FieldError[] = [];
  const notes = text(body, "notes", LIMITS.notes, "notes", errors);
  return done({ notes }, errors);
}

export function parseClose(body: unknown, startedAt: string, now: Date): Parsed<{ endedAt: string }> {
  if (body !== undefined && body !== null && !isObject(body)) return fail("invalid_body", "");
  const raw = (body as Record<string, unknown> | null | undefined)?.endedAt;
  let endMs = now.getTime();
  if (raw !== undefined) {
    const ms = timestamp(raw);
    if (ms === null) return fail("invalid_date", "endedAt");
    if (ms > now.getTime() + SKEW_MS) return fail("in_future", "endedAt");
    endMs = Math.min(ms, now.getTime());
  }
  const startMs = Date.parse(startedAt);
  if (endMs < startMs) return fail("before_start", "endedAt");
  if (endMs - startMs > MAX_TRIP_MS) return fail("trip_too_long", "endedAt");
  return { ok: true, value: { endedAt: new Date(endMs).toISOString() } };
}

function temp(raw: unknown, field: string, errors: FieldError[]): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    errors.push({ code: "invalid_type", field });
    return null;
  }
  if (raw < TEMP_LOW || raw > TEMP_HIGH) {
    errors.push({ code: "out_of_range", field });
    return null;
  }
  return raw;
}

/** `path` is the line's field prefix, e.g. `lines[0]`. */
export function parseLine(body: unknown, path: string): Parsed<Required<LineInput>> {
  if (!isObject(body)) return fail("invalid_body", path);
  const errors: FieldError[] = [];
  const f = (k: string) => `${path}.${k}`;
  const product = text(body, "product", LIMITS.product, f("product"), errors, true);
  const q = body.quantity;
  if (typeof q !== "number" || !Number.isFinite(q) || q <= 0 || q > MAX_QUANTITY) errors.push({ code: "invalid_quantity", field: f("quantity") });
  const unit = text(body, "unit", LIMITS.unit, f("unit"), errors);
  const lot = text(body, "lot", LIMITS.lot, f("lot"), errors);
  const hasMin = body.tempMin !== undefined && body.tempMin !== null;
  const hasMax = body.tempMax !== undefined && body.tempMax !== null;
  let tempMin: number | null = null;
  let tempMax: number | null = null;
  if (hasMin !== hasMax) errors.push({ code: "pair_required", field: f(hasMin ? "tempMax" : "tempMin") });
  else if (hasMin && hasMax) {
    tempMin = temp(body.tempMin, f("tempMin"), errors);
    tempMax = temp(body.tempMax, f("tempMax"), errors);
    if (tempMin !== null && tempMax !== null && tempMin > tempMax) errors.push({ code: "invalid_range", field: f("tempMin") });
  }
  return done({ product: product ?? "", quantity: q as number, unit, lot, tempMin, tempMax }, errors);
}

function parseLines(raw: unknown, errors: FieldError[]): LineInput[] {
  if (!Array.isArray(raw)) {
    errors.push({ code: "invalid_type", field: "lines" });
    return [];
  }
  if (raw.length > MAX_LINES) {
    errors.push({ code: "too_many_lines", field: "lines" });
    return [];
  }
  const out: LineInput[] = [];
  raw.forEach((l, i) => {
    const r = parseLine(l, `lines[${i}]`);
    if (r.ok) out.push(r.value);
    else errors.push(...r.errors);
  });
  return out;
}

export function parseRemito(body: unknown): Parsed<Required<Pick<RemitoInput, "lines">> & RemitoInput> {
  if (!isObject(body)) return fail("invalid_body", "");
  const errors: FieldError[] = [];
  const number = text(body, "number", LIMITS.number, "number", errors, true);
  const customer = text(body, "customer", LIMITS.customer, "customer", errors, true);
  const destination = text(body, "destination", LIMITS.destination, "destination", errors);
  const notes = text(body, "notes", LIMITS.notes, "notes", errors);
  const lines = body.lines === undefined ? [] : parseLines(body.lines, errors);
  return done({ number: number ?? "", customer: customer ?? "", destination, notes, lines }, errors);
}

/** Only the keys present in the body are returned; `lines` replaces the whole array. */
export function parseRemitoPatch(body: unknown): Parsed<RemitoPatch> {
  if (!isObject(body)) return fail("invalid_body", "");
  const errors: FieldError[] = [];
  const out: RemitoPatch = {};
  let any = false;
  if ("number" in body) { any = true; out.number = text(body, "number", LIMITS.number, "number", errors, true) ?? ""; }
  if ("customer" in body) { any = true; out.customer = text(body, "customer", LIMITS.customer, "customer", errors, true) ?? ""; }
  if ("destination" in body) { any = true; out.destination = text(body, "destination", LIMITS.destination, "destination", errors); }
  if ("notes" in body) { any = true; out.notes = text(body, "notes", LIMITS.notes, "notes", errors); }
  if ("lines" in body) { any = true; out.lines = parseLines(body.lines, errors); }
  if (!any) return fail("empty_patch", "");
  return done(out, errors);
}

// --- stops, remito links and the multi-unit listing ---

const isId = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;

/** `{ geofenceId }` of an "add stop" body, or null when invalid. */
export function parseStopBody(body: unknown): number | null {
  return isObject(body) && isId(body.geofenceId) ? body.geofenceId : null;
}

/** The geofence ids planned at trip creation: absent means none, anything but an array of ids is invalid (null). */
export function parseStopIds(raw: unknown): number[] | null {
  if (raw === undefined) return [];
  return Array.isArray(raw) && raw.every(isId) ? (raw as number[]) : null;
}

/** `{ stopIds }` of a reorder body, or null when invalid. Whether it matches the trip's stops is the store's call. */
export function parseStopOrder(body: unknown): number[] | null {
  return isObject(body) && Array.isArray(body.stopIds) && body.stopIds.every(isId) ? (body.stopIds as number[]) : null;
}

/** `stopId` of a remito body: absent (keep), null (trip-level) or a stop id. */
export function parseStopLink(body: unknown): { ok: true; present: boolean; value: number | null } | { ok: false } {
  if (!isObject(body) || !("stopId" in body) || body.stopId === undefined) return { ok: true, present: false, value: null };
  if (body.stopId === null) return { ok: true, present: true, value: null };
  return isId(body.stopId) ? { ok: true, present: true, value: body.stopId } : { ok: false };
}

/** Widest range a multi-unit listing may cover. */
export const MAX_LIST_RANGE_MS = 31 * 24 * 3_600_000;

export interface TripListQuery {
  status: "open" | "closed" | undefined;
  from: string | undefined;
  to: string | undefined;
  /** An optional narrowing; the route always intersects it with the caller's visible devices. */
  deviceIds: number[] | undefined;
}

/**
 * `status`, `from`, `to`, `deviceIds` of GET /trips. Anything that can include closed trips (status closed or absent) needs
 * both bounds, at most 31 days apart; open trips need no range, but one that is given is validated the same way.
 */
export function parseTripListQuery(params: URLSearchParams): Parsed<TripListQuery> {
  const errors: FieldError[] = [];
  const rawStatus = params.get("status");
  if (rawStatus !== null && rawStatus !== "open" && rawStatus !== "closed") errors.push({ code: "invalid_status", field: "status" });
  const status = rawStatus === "open" || rawStatus === "closed" ? rawStatus : undefined;

  const bound = (key: "from" | "to"): number | null | undefined => {
    const raw = params.get(key);
    if (raw === null) return undefined;
    const ms = timestamp(raw);
    if (ms === null) errors.push({ code: "invalid_date", field: key });
    return ms;
  };
  const from = bound("from");
  const to = bound("to");
  if (errors.length === 0) {
    if (status !== "open" && (from === undefined || to === undefined)) errors.push({ code: "range_required", field: from === undefined ? "from" : "to" });
    else if (from !== undefined && to !== undefined && from !== null && to !== null && (to < from || to - from > MAX_LIST_RANGE_MS)) {
      errors.push({ code: "invalid_range", field: "to" });
    }
  }

  let deviceIds: number[] | undefined;
  const rawIds = params.get("deviceIds");
  if (rawIds !== null) {
    const parts = rawIds.split(",");
    const nums = parts.map((p) => (/^[1-9]\d*$/.test(p) ? Number(p) : NaN));
    if (nums.some((n) => !Number.isSafeInteger(n))) errors.push({ code: "invalid_ids", field: "deviceIds" });
    else deviceIds = [...new Set(nums)];
  }
  const iso = (ms: number | null | undefined) => (typeof ms === "number" ? new Date(ms).toISOString() : undefined);
  return done({ status, from: iso(from), to: iso(to), deviceIds }, errors);
}
