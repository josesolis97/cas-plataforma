// Pure stop-visit logic: folds position windows against frozen stop areas and yields per-stop status, visits,
// out-of-sequence flags and an informational temperature summary. No I/O; composable with the trip accumulator in the
// same pass (both share admitWindow, so both see the same admitted fixes).

import { contains, distanceToAreaMeters, pointToSegmentMeters } from "./geo";
import { admitWindow, type PositionInput, type WindowCursor } from "./tripsnapshot";
import type { Area } from "./wkt";

/** Runs of in-area fixes separated by at most this much merge into one visit (same semantics as cas-wait). */
export const MERGE_GAP_MS = 10 * 60_000;
/** A gap between consecutive fixes longer than this may hide a stay. */
export const GAP_THRESHOLD_MS = 10 * 60_000;
/** A gap only matters to a stop when it passes within this distance of the stop's area. */
export const PROXIMITY_M = 200;
export const DEFAULT_MIN_DWELL_MS = 2 * 60_000;

const MINUTE = 60_000;
const EARTH_RADIUS_M = 6378137;
const toRad = (deg: number): number => (deg * Math.PI) / 180;
const round2 = (x: number) => Math.round(x * 100) / 100;

export interface PlannedStop {
  id: number;
  position: number;
  /** Frozen area; null when the stored geometry is unsupported. */
  area: Area | null;
}

export type StopStatus = "visited" | "not_visited" | "insufficient_data" | "unsupported_geometry";

export interface StopVisit {
  arrival: string;
  departure: string;
  dwellMs: number;
  /** The stay was already running at the first usable fix, so the real arrival may be earlier. */
  arrivalClipped: boolean;
  /** The stay was still running at the last usable fix, so the real departure may be later. */
  departureClipped: boolean;
}

export interface StopTemp {
  /** Held-value segments overlapping the stay windows (not raw readings); 0 means no valid reading ("Sin datos"). */
  segments: number;
  min: number | null;
  max: number | null;
  /** Time-weighted average (each held value weighted by the time it was held) over the covered part of the stay windows. */
  avg: number | null;
  gapMinutes: number;
}

export interface StopResult {
  stopId: number;
  position: number;
  status: StopStatus;
  firstArrival: string | null;
  lastDeparture: string | null;
  visitCount: number;
  totalDwellMs: number;
  /** Qualifying visits only. */
  visits: StopVisit[];
  outOfSequence: boolean;
  temp: StopTemp | null;
}

export interface StopsFinished {
  minDwellMs: number;
  stops: StopResult[];
}

interface RawVisit {
  arrivalMs: number;
  departureMs: number;
  arrivalClipped: boolean;
}

/** Lat/lon bounding box. */
interface Box {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

interface StopState {
  readonly stop: PlannedStop;
  /** The area expanded by PROXIMITY_M; a fix outside it is definitively outside and far. Null without an area. */
  readonly box: Box | null;
  readonly visits: readonly RawVisit[];
  /** The previous usable fix was inside the area. */
  readonly inside: boolean;
  /** Some gap could have hidden a stay at this stop. */
  readonly gapNear: boolean;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type MutableState = Omit<Mutable<StopState>, "visits"> & { visits: RawVisit[] };

const M_PER_DEG_LAT = (EARTH_RADIUS_M * Math.PI) / 180;
/** Safety factor so the planar degree conversion never under-covers the exact (haversine/planar) distances. */
const BOX_MARGIN = 1.05;

/** Bounding box of the area expanded by PROXIMITY_M (conservative: wider than the exact proximity region). */
function expandedBox(area: Area): Box {
  let minLat: number, maxLat: number, minLon: number, maxLon: number, pad: number;
  if (area.shape === "circle") {
    pad = area.radiusM + PROXIMITY_M;
    minLat = maxLat = area.lat;
    minLon = maxLon = area.lon;
  } else {
    pad = PROXIMITY_M;
    minLat = Math.min(...area.ring.map((v) => v.lat));
    maxLat = Math.max(...area.ring.map((v) => v.lat));
    minLon = Math.min(...area.ring.map((v) => v.lon));
    maxLon = Math.max(...area.ring.map((v) => v.lon));
  }
  const dLat = (pad * BOX_MARGIN) / M_PER_DEG_LAT;
  // Longitude degrees shrink with latitude: use the box edge nearest a pole (smallest cos) to stay conservative.
  const cos = Math.cos(toRad(Math.min(89, Math.max(Math.abs(minLat), Math.abs(maxLat)) + dLat)));
  const dLon = (pad * BOX_MARGIN) / (M_PER_DEG_LAT * cos);
  return { minLat: minLat - dLat, maxLat: maxLat + dLat, minLon: minLon - dLon, maxLon: maxLon + dLon };
}

const inBox = (b: Box, lat: number, lon: number): boolean => lat >= b.minLat && lat <= b.maxLat && lon >= b.minLon && lon <= b.maxLon;
const segmentTouchesBox = (b: Box, p: Fix, q: Fix): boolean =>
  Math.max(p.lat, q.lat) >= b.minLat && Math.min(p.lat, q.lat) <= b.maxLat && Math.max(p.lon, q.lon) >= b.minLon && Math.min(p.lon, q.lon) <= b.maxLon;

interface Fix {
  ms: number;
  lat: number;
  lon: number;
}

export interface StopsAccumulator {
  readonly startMs: number;
  readonly endMs: number;
  readonly minDwellMs: number;
  readonly cursor: WindowCursor;
  readonly prev: Fix | null;
  readonly states: readonly StopState[];
}

export interface StopsOptions {
  minDwellMs?: number;
}

export function initStops(stops: readonly PlannedStop[], startedAt: string, endedAt: string, opts: StopsOptions = {}): StopsAccumulator {
  const startMs = Date.parse(startedAt);
  const endMs = Date.parse(endedAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) throw new RangeError("invalid trip interval");
  return {
    startMs,
    endMs,
    minDwellMs: opts.minDwellMs ?? DEFAULT_MIN_DWELL_MS,
    cursor: { lastFixMs: null, lastIds: [] },
    prev: null,
    states: stops.map((stop) => ({ stop, box: stop.area ? expandedBox(stop.area) : null, visits: [], inside: false, gapNear: false })),
  };
}

const usable = (p: PositionInput): p is PositionInput & { latitude: number; longitude: number } =>
  typeof p.latitude === "number" && typeof p.longitude === "number" && Number.isFinite(p.latitude) && Number.isFinite(p.longitude) && !(p.latitude === 0 && p.longitude === 0);

/** Orientation-based proper/touching intersection of segments p1p2 and p3p4 in planar coordinates. */
function segmentsIntersect(p1: [number, number], p2: [number, number], p3: [number, number], p4: [number, number]): boolean {
  const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const onSeg = (a: [number, number], b: [number, number], c: [number, number]) =>
    Math.min(a[0], b[0]) <= c[0] && c[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= c[1] && c[1] <= Math.max(a[1], b[1]);
  const d1 = cross(p3, p4, p1);
  const d2 = cross(p3, p4, p2);
  const d3 = cross(p1, p2, p3);
  const d4 = cross(p1, p2, p4);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  return (d1 === 0 && onSeg(p3, p4, p1)) || (d2 === 0 && onSeg(p3, p4, p2)) || (d3 === 0 && onSeg(p1, p2, p3)) || (d4 === 0 && onSeg(p1, p2, p4));
}

/** Whether the straight segment a-b passes within PROXIMITY_M of the area (inside counts). */
function segmentNearArea(area: Area, a: Fix, b: Fix): boolean {
  if (area.shape === "circle") return pointToSegmentMeters(area.lat, area.lon, a.lat, a.lon, b.lat, b.lon) - area.radiusM <= PROXIMITY_M;
  const kx = EARTH_RADIUS_M * Math.cos(toRad(a.lat));
  const project = (lat: number, lon: number): [number, number] => [toRad(lon - a.lon) * kx, toRad(lat - a.lat) * EARTH_RADIUS_M];
  const pa = project(a.lat, a.lon);
  const pb = project(b.lat, b.lon);
  const ring = area.ring;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const v = ring[i]!;
    const w = ring[j]!;
    if (segmentsIntersect(pa, pb, project(v.lat, v.lon), project(w.lat, w.lon))) return true;
    if (pointToSegmentMeters(v.lat, v.lon, a.lat, a.lon, b.lat, b.lon) <= PROXIMITY_M) return true;
  }
  return false;
}

/** Could a gap between fixes a and b (a === b for a window edge) have hidden a stay at the area? */
function gapCouldHide(area: Area, box: Box, a: Fix, b: Fix): boolean {
  if (!segmentTouchesBox(box, a, b)) return false; // the whole segment, endpoints included, is far from the area
  return (
    (inBox(box, a.lat, a.lon) && distanceToAreaMeters(area, a.lat, a.lon) <= PROXIMITY_M) ||
    (inBox(box, b.lat, b.lon) && distanceToAreaMeters(area, b.lat, b.lon) <= PROXIMITY_M) ||
    segmentNearArea(area, a, b)
  );
}

/** Updates the (cloned) state in place for one usable fix. */
function advance(s: MutableState, fix: Fix, prev: Fix | null, startMs: number, firstFix: boolean): void {
  const area = s.stop.area;
  const box = s.box;
  if (!area || !box) return;
  if (!s.gapNear) {
    if (prev && fix.ms - prev.ms > GAP_THRESHOLD_MS) s.gapNear = gapCouldHide(area, box, prev, fix);
    else if (!prev && firstFix && fix.ms - startMs > GAP_THRESHOLD_MS) s.gapNear = gapCouldHide(area, box, fix, fix);
  }
  // Outside the expanded box the fix is definitively outside and far; inside it, the cheap containment test decides.
  const inside = inBox(box, fix.lat, fix.lon) && contains(area, fix.lat, fix.lon);
  if (inside) {
    const visits = s.visits;
    const tail = visits[visits.length - 1];
    if (tail && (s.inside || fix.ms - tail.departureMs <= MERGE_GAP_MS)) visits[visits.length - 1] = { ...tail, departureMs: fix.ms };
    else visits.push({ arrivalMs: fix.ms, departureMs: fix.ms, arrivalClipped: firstFix });
  }
  s.inside = inside;
}

/** Folds one window into a NEW accumulator; the input is not modified (states are cloned once per call). */
export function foldStops(acc: StopsAccumulator, window: readonly PositionInput[]): StopsAccumulator {
  const { admitted, cursor } = admitWindow(acc.startMs, acc.endMs, acc.cursor, window);
  const states: MutableState[] = acc.states.map((s) => ({ ...s, visits: s.visits.slice() }));
  let prev = acc.prev;
  for (const { p, ms } of admitted) {
    if (!usable(p)) continue; // missing data, not evidence: it neither shortens a gap nor proves absence
    const fix: Fix = { ms, lat: p.latitude, lon: p.longitude };
    const firstFix = prev === null;
    for (const s of states) advance(s, fix, prev, acc.startMs, firstFix);
    prev = fix;
  }
  return { ...acc, cursor, prev, states };
}

function qualifying(s: StopState, minDwellMs: number): RawVisit[] {
  return s.visits.filter((v) => v.departureMs - v.arrivalMs >= minDwellMs);
}

/** Per-stop status and visits. Pure; the accumulator is not modified. Temperature is added by evaluateStops. */
export function finishStops(acc: StopsAccumulator): StopsFinished {
  const { prev, minDwellMs } = acc;
  const results: StopResult[] = acc.states.map((s) => {
    const base = { stopId: s.stop.id, position: s.stop.position, outOfSequence: false, temp: null };
    const empty = { firstArrival: null, lastDeparture: null, visitCount: 0, totalDwellMs: 0, visits: [] as StopVisit[] };
    const area = s.stop.area;
    if (!area) return { ...base, ...empty, status: "unsupported_geometry" as const };
    if (!prev) return { ...base, ...empty, status: "insufficient_data" as const };
    const good = qualifying(s, minDwellMs);
    if (good.length > 0) {
      const visits: StopVisit[] = good.map((v) => ({
        arrival: new Date(v.arrivalMs).toISOString(),
        departure: new Date(v.departureMs).toISOString(),
        dwellMs: v.departureMs - v.arrivalMs,
        arrivalClipped: v.arrivalClipped,
        departureClipped: v === s.visits[s.visits.length - 1] && s.inside,
      }));
      return {
        ...base,
        status: "visited" as const,
        firstArrival: visits[0]!.arrival,
        lastDeparture: visits[visits.length - 1]!.departure,
        visitCount: visits.length,
        totalDwellMs: visits.reduce((sum, v) => sum + v.dwellMs, 0),
        visits,
      };
    }
    const endGap = acc.endMs - prev.ms > GAP_THRESHOLD_MS && gapCouldHide(area, s.box!, prev, prev);
    return { ...base, ...empty, status: s.gapNear || endGap ? ("insufficient_data" as const) : ("not_visited" as const) };
  });

  // Out of sequence: some stop planned earlier was first reached later. Only visited stops take part.
  const visited = results.filter((r) => r.status === "visited");
  for (const r of results) {
    if (r.status !== "visited") continue;
    r.outOfSequence = visited.some((o) => o.position < r.position && Date.parse(o.firstArrival!) > Date.parse(r.firstArrival!));
  }
  return { minDwellMs, stops: results };
}

interface HeldSegment {
  fromMs: number;
  toMs: number;
  value: number;
}

function stopTemp(visits: readonly StopVisit[], segments: readonly HeldSegment[]): StopTemp {
  const windows = visits.map((v) => ({ from: Date.parse(v.arrival), to: Date.parse(v.departure) }));
  let count = 0;
  let min = Infinity;
  let max = -Infinity;
  let weighted = 0;
  let coveredMs = 0;
  for (const w of windows) {
    for (const g of segments) {
      const from = Math.max(w.from, g.fromMs);
      const to = Math.min(w.to, g.toMs);
      if (to <= from) continue;
      count++;
      min = Math.min(min, g.value);
      max = Math.max(max, g.value);
      weighted += g.value * (to - from);
      coveredMs += to - from;
    }
  }
  const stayMs = windows.reduce((sum, w) => sum + (w.to - w.from), 0);
  return {
    segments: count,
    min: count ? min : null,
    max: count ? max : null,
    avg: coveredMs > 0 ? weighted / coveredMs : null,
    gapMinutes: round2((stayMs - coveredMs) / MINUTE),
  };
}

/**
 * finishStops plus the informational temperature of every visited stop, from the trip accumulator's held-value
 * segments (already sanitized) intersected with the stay windows. Never affects the trip verdict.
 */
export function evaluateStops(acc: StopsAccumulator, segments: readonly HeldSegment[]): StopsFinished {
  const done = finishStops(acc);
  for (const r of done.stops) if (r.status === "visited") r.temp = stopTemp(r.visits, segments);
  return done;
}
