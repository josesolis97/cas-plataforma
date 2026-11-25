// Pure trip evidence logic: temp1 sanitizing, incremental folding of position
// windows, and cold-chain verdicts. No I/O: positions are fed window by window
// (foldWindow) and discarded; finishAccumulator yields the persistable summary.

import type { StopsSection } from "./stopsnapshot";
import type { CloseData, TripVerdict } from "./trips-store";

export const STALE_GAP_MS = 10 * 60_000;
export const MIN_COVERAGE = 0.8;
export const BUCKET_MS = 5 * 60_000;
export const MAX_BUCKETS = 2016;
export const TEMP_LOW = -40;
export const TEMP_HIGH = 60;
const SENTINEL = 327.67;
const MINUTE = 60_000;
const CONSTANT_MIN_TRIP_MS = 60 * MINUTE;

export type RejectReason = "missing" | "non_numeric" | "all_zero" | "sentinel" | "zero" | "out_of_range";
export type SanitizedTemp = { ok: true; value: number } | { ok: false; reason: RejectReason };

export function sanitizeTemp(raw: unknown): SanitizedTemp {
  if (raw === undefined || raw === null) return { ok: false, reason: "missing" };
  let v: number;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return { ok: false, reason: "non_numeric" };
    v = raw;
  } else if (typeof raw === "string") {
    const s = raw.trim().replace(/\s*°\s*C$/i, "").trim();
    if (s === "") return { ok: false, reason: "missing" };
    if (!/^-?\d+(\.\d+)?$/.test(s)) return { ok: false, reason: "non_numeric" };
    if (/^0{2,}$/.test(s)) return { ok: false, reason: "all_zero" };
    v = Number(s);
  } else {
    return { ok: false, reason: "non_numeric" };
  }
  if (Math.abs(v) === SENTINEL) return { ok: false, reason: "sentinel" };
  if (v === 0) return { ok: false, reason: "zero" };
  if (v < TEMP_LOW || v > TEMP_HIGH) return { ok: false, reason: "out_of_range" };
  return { ok: true, value: v };
}

export interface PositionInput {
  id: number;
  fixTime: string;
  latitude?: number;
  longitude?: number;
  attributes?: Record<string, unknown>;
}

export interface PositionPoint {
  fixTime: string;
  latitude: number | null;
  longitude: number | null;
}

export interface Bucket {
  t: string;
  min: number;
  max: number;
}

interface HoldSegment {
  fromMs: number;
  toMs: number;
  value: number;
}

export interface Accumulator {
  readonly startMs: number;
  readonly endMs: number;
  readonly lastFixMs: number | null;
  readonly lastIds: readonly number[];
  readonly first: PositionPoint | null;
  readonly last: PositionPoint | null;
  readonly firstDistance: number | null;
  readonly lastDistance: number | null;
  /** True once totalDistance decreased between two consecutive counted positions. */
  readonly distanceReset: boolean;
  readonly battery: { last: number; min: number } | null;
  readonly rejected: Readonly<Partial<Record<RejectReason, number>>>;
  readonly prev: { t: number; v: number } | null;
  readonly segments: readonly HoldSegment[];
  readonly buckets: ReadonlyMap<number, { min: number; max: number }>;
  readonly distinct: ReadonlySet<number>;
  readonly count: number;
  readonly mean: number;
  readonly m2: number;
  readonly positions: number;
}

export function initAccumulator(startedAt: string, endedAt: string): Accumulator {
  const startMs = Date.parse(startedAt);
  const endMs = Date.parse(endedAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) throw new RangeError("invalid trip interval");
  return {
    startMs, endMs, lastFixMs: null, lastIds: [], first: null, last: null, firstDistance: null, lastDistance: null, distanceReset: false,
    battery: null, rejected: {}, prev: null, segments: [], buckets: new Map(), distinct: new Set(), count: 0, mean: 0, m2: 0, positions: 0,
  };
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function holdUntil(segments: HoldSegment[], prev: { t: number; v: number }, untilMs: number, endMs: number): void {
  const to = Math.min(untilMs, prev.t + STALE_GAP_MS, endMs);
  if (to <= prev.t) return;
  const tail = segments[segments.length - 1];
  if (tail && tail.toMs === prev.t && tail.value === prev.v) segments[segments.length - 1] = { ...tail, toMs: to };
  else segments.push({ fromMs: prev.t, toMs: to, value: prev.v });
}

export interface WindowCursor {
  readonly lastFixMs: number | null;
  readonly lastIds: readonly number[];
}

export interface AdmittedFix {
  p: PositionInput;
  ms: number;
}

/**
 * Shared window admission for every accumulator folded in the same pass: keeps fixes inside [startMs, endMs] with a
 * parseable time, orders them by time then id, and drops out-of-order fixes and duplicates (same time and id) relative
 * to the cursor left by earlier windows. Pure: returns the admitted fixes and the advanced cursor.
 */
export function admitWindow(startMs: number, endMs: number, cursor: WindowCursor, window: readonly PositionInput[]): { admitted: AdmittedFix[]; cursor: WindowCursor } {
  let { lastFixMs, lastIds } = cursor;
  const sorted = window
    .map((p) => ({ p, ms: Date.parse(p.fixTime) }))
    .filter((x) => Number.isFinite(x.ms) && x.ms >= startMs && x.ms <= endMs)
    .sort((a, b) => a.ms - b.ms || a.p.id - b.p.id);
  const admitted: AdmittedFix[] = [];
  for (const x of sorted) {
    if (lastFixMs !== null && (x.ms < lastFixMs || (x.ms === lastFixMs && lastIds.includes(x.p.id)))) continue;
    lastIds = x.ms === lastFixMs ? [...lastIds, x.p.id] : [x.p.id];
    lastFixMs = x.ms;
    admitted.push(x);
  }
  return { admitted, cursor: { lastFixMs, lastIds } };
}

/** Folds one window of positions into a NEW accumulator; the input is not modified. */
export function foldWindow(acc: Accumulator, window: readonly PositionInput[]): Accumulator {
  let { lastFixMs, lastIds, first, last, firstDistance, lastDistance, distanceReset, battery, prev, count, mean, m2, positions } = acc;
  const rejected = { ...acc.rejected };
  const segments = acc.segments.slice();
  const buckets = new Map(acc.buckets);
  const distinct = new Set(acc.distinct);

  const admittedWindow = admitWindow(acc.startMs, acc.endMs, { lastFixMs, lastIds }, window);
  for (const { p, ms } of admittedWindow.admitted) {
    positions++;
    const point = { fixTime: p.fixTime, latitude: num(p.latitude), longitude: num(p.longitude) };
    first ??= point;
    last = point;

    const attrs = p.attributes ?? {};
    const dist = num(attrs.totalDistance);
    if (dist !== null && dist >= 0) {
      if (lastDistance !== null && dist < lastDistance) distanceReset = true;
      firstDistance ??= dist;
      lastDistance = dist;
    }
    const bat = num(attrs.bateriaEye);
    if (bat !== null) battery = { last: bat, min: battery ? Math.min(battery.min, bat) : bat };

    const t = sanitizeTemp(attrs.temp1);
    if (!t.ok) {
      rejected[t.reason] = (rejected[t.reason] ?? 0) + 1;
      continue;
    }
    if (prev) holdUntil(segments, prev, ms, acc.endMs);
    prev = { t: ms, v: t.value };
    count++;
    const d = t.value - mean;
    mean += d / count;
    m2 += d * (t.value - mean);
    distinct.add(t.value);
    const idx = Math.floor((ms - acc.startMs) / BUCKET_MS);
    if (idx < MAX_BUCKETS) {
      const b = buckets.get(idx);
      buckets.set(idx, b ? { min: Math.min(b.min, t.value), max: Math.max(b.max, t.value) } : { min: t.value, max: t.value });
    }
  }
  ({ lastFixMs, lastIds } = admittedWindow.cursor);
  return { ...acc, lastFixMs, lastIds, first, last, firstDistance, lastDistance, distanceReset, battery, rejected, prev, segments, buckets, distinct, count, mean, m2, positions };
}

export interface TempSummary {
  samples: number;
  rejected: Partial<Record<RejectReason, number>>;
  min: number | null;
  max: number | null;
  avg: number | null;
  /** Population standard deviation of the valid samples. */
  stddev: number | null;
  distinctValues: number;
  coveredMinutes: number;
  gapMinutes: number;
  coverage: number;
  /** Informational: one distinct value over a trip longer than 1 h. Does not change the verdict. */
  constantReading: boolean;
  buckets: Bucket[];
}

export interface TripSummary {
  startedAt: string;
  endedAt: string;
  positions: number;
  km: number | null;
  /** Why km is null although distance data exists: the odometer counter went backwards. */
  kmUnavailable?: "distance_inconsistent";
  start: PositionPoint | null;
  end: PositionPoint | null;
  bateriaEye: { last: number; min: number } | null;
  temp: TempSummary;
}

export interface Finished {
  summary: TripSummary;
  /** Held-value segments, needed by evaluateLines; not meant to be persisted. */
  segments: readonly HoldSegment[];
  distinct: readonly number[];
}

const round2 = (x: number) => Math.round(x * 100) / 100;

export function finishAccumulator(acc: Accumulator): Finished {
  const segments = acc.segments.slice();
  if (acc.prev) holdUntil(segments, acc.prev, acc.endMs, acc.endMs);
  const durationMs = acc.endMs - acc.startMs;
  const coveredMs = segments.reduce((s, g) => s + (g.toMs - g.fromMs), 0);
  const values = [...acc.distinct];
  const km = !acc.distanceReset && acc.firstDistance !== null && acc.lastDistance !== null
    ? Math.round(acc.lastDistance - acc.firstDistance) / 1000
    : null;
  const n = acc.count;
  const buckets = [...acc.buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([i, b]) => ({ t: new Date(acc.startMs + i * BUCKET_MS).toISOString(), min: b.min, max: b.max }));
  return {
    segments,
    distinct: values,
    summary: {
      startedAt: new Date(acc.startMs).toISOString(),
      endedAt: new Date(acc.endMs).toISOString(),
      positions: acc.positions,
      km,
      ...(acc.distanceReset ? { kmUnavailable: "distance_inconsistent" as const } : {}),
      start: acc.first,
      end: acc.last,
      bateriaEye: acc.battery,
      temp: {
        samples: n,
        rejected: { ...acc.rejected },
        min: n ? Math.min(...values) : null,
        max: n ? Math.max(...values) : null,
        avg: n ? acc.mean : null,
        stddev: n ? Math.sqrt(acc.m2 / n) : null,
        distinctValues: values.length,
        coveredMinutes: round2(coveredMs / MINUTE),
        gapMinutes: round2((durationMs - coveredMs) / MINUTE),
        coverage: durationMs > 0 ? coveredMs / durationMs : 0,
        constantReading: values.length === 1 && durationMs > CONSTANT_MIN_TRIP_MS,
        buckets,
      },
    },
  };
}

export type LineVerdict = Exclude<TripVerdict, "not_applicable">;

export interface LineRange {
  id: number;
  tempMin: number | null;
  tempMax: number | null;
}

export interface LineResult {
  lineId: number;
  verdict: LineVerdict;
  minutesOutOfRange: number;
  coverage: number;
  samples: number;
}

const SEVERITY: Record<LineVerdict, number> = { compliant: 0, insufficient_coverage: 1, no_data: 2, deviation: 3 };

/** Per-line verdicts (inclusive range, zero tolerance) and the worst-line trip verdict. */
export function evaluateLines(f: Finished, lines: readonly LineRange[]): { verdict: TripVerdict; lines: LineResult[] } {
  const results: LineResult[] = [];
  for (const l of lines) {
    if (l.tempMin === null || l.tempMax === null) continue;
    const { tempMin: lo, tempMax: hi } = l;
    const outside = (v: number) => v < lo || v > hi;
    const outMs = f.segments.reduce((s, g) => (outside(g.value) ? s + (g.toMs - g.fromMs) : s), 0);
    const { samples, coverage } = f.summary.temp;
    const verdict: LineVerdict = f.distinct.some(outside)
      ? "deviation"
      : samples === 0
        ? "no_data"
        : coverage < MIN_COVERAGE
          ? "insufficient_coverage"
          : "compliant";
    results.push({ lineId: l.id, verdict, minutesOutOfRange: round2(outMs / MINUTE), coverage, samples });
  }
  if (results.length === 0) return { verdict: "not_applicable", lines: [] };
  const worst = results.reduce((w, r) => (SEVERITY[r.verdict] > SEVERITY[w] ? r.verdict : w), "compliant" as LineVerdict);
  return { verdict: worst, lines: results };
}

/** Layout version of the stored snapshot; bump when its shape changes so old rows stay readable. */
export const SNAPSHOT_VERSION = 2;
const METERS_PER_KM = 1000;

/** Whole meters for the `distance_m` column; unknown stays unknown. */
export const kmToMeters = (km: number | null): number | null => (km === null ? null : Math.round(km * METERS_PER_KM));

/**
 * The record a close writes, from the folded positions and the lines to evaluate. Pure; the summary is serialized here
 * (or passed in already serialized) so the write transaction does not have to.
 */
export function buildCloseData(f: Finished, endedAt: string, lines: readonly LineRange[], stops: StopsSection, summaryJson: string = JSON.stringify(f.summary)): CloseData {
  const evaluated = evaluateLines(f, lines);
  return {
    closedAt: endedAt,
    verdict: evaluated.verdict,
    distanceM: kmToMeters(f.summary.km),
    coverage: f.summary.temp.coverage,
    // Segments and distinct values only exist to evaluate lines; the buckets inside the summary are the audit evidence.
    snapshot: { summaryJson, lines: evaluated.lines, stops },
    snapshotVersion: SNAPSHOT_VERSION,
  };
}

const sameRanges = (a: readonly LineRange[], b: readonly LineRange[]): boolean =>
  a.length === b.length && a.every((l, i) => l.id === b[i]!.id && l.tempMin === b[i]!.tempMin && l.tempMax === b[i]!.tempMax);

/**
 * Does the heavy work (evaluation and summary serialization) up front for `preLines`, and returns the callback for the
 * write transaction: it keeps that result when the lines read inside the transaction are the same, else re-evaluates.
 */
export function closeBuilder(f: Finished, endedAt: string, preLines: readonly LineRange[], stops: StopsSection): (lines: readonly LineRange[]) => CloseData {
  const summaryJson = JSON.stringify(f.summary);
  const pre = buildCloseData(f, endedAt, preLines, stops, summaryJson);
  return (lines) => (sameRanges(lines, preLines) ? pre : buildCloseData(f, endedAt, lines, stops, summaryJson));
}
