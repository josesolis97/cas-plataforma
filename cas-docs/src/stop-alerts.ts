// Pure per-trip stop tracker. Wraps the stop-visit fold (stopvisits.ts) in a serializable state that can be advanced
// window by window across worker cycles. No I/O and no clock: callers pass `nowMs` explicitly.
//
// Gap flags (W1). The tracker reads the same raw visits that `finishStops` turns into qualifying visits, and mirrors
// its two gap-related flags exactly:
//  - `arrivalClipped` (the stay was already running at the first usable fix) is reported as-is on the first visit.
//  - `departureClipped` (the stay is still running at the last usable fix) is `tail visit && inside`, same formula
//    as stopvisits.ts; the tracker exposes it as a null departure, so an open stay never yields a departure.
//  - `gapNear` (a data gap near the area could have hidden a stay) only downgrades a stop WITHOUT qualifying visits
//    to `insufficient_data` in finishStops. The tracker never reads it: a stop without a qualifying visit is simply
//    "pending", so a hole in the data can never produce an arrival or departure event.
// Tracker-vs-finishStops parity is locked by test/stop-alerts.test.ts.
//
// Fingerprint scope. `planFingerprint` covers the stops (id + WKT) and the dwell threshold only. It deliberately does
// NOT include the trip's `startedAt`, so `reconcilePlan` also compares the accumulator start with `startedAt` and
// rebuilds (marks carried over by stopId) when the start was edited.
//
// Geometry edit mid-stay. Marks are keyed by stopId and survive a rebuild. If an area is edited while the arrival is
// handled and the departure is not, the rebuilt history may yield a different first qualifying visit (v0). The rule is
// first-visit-only per stop id: the arrival is never emailed again and the departure is taken from the NEW v0, at most
// once. The departure email can therefore carry an arrival time that differs from the arrival email. Locked by test.
// Late fixes: a fix older than the accumulator cursor is dropped (admitWindow semantics); this is accepted.

import { createHash } from "node:crypto";
import { DEFAULT_MIN_DWELL_MS, foldStops, initStops, MERGE_GAP_MS, type PlannedStop, type StopsAccumulator, type StopVisit } from "./stopvisits";
import type { PositionInput } from "./tripsnapshot";
import { parseWkt } from "./wkt";

const MINUTE = 60_000;
/** Each read re-reads this much of the previous window; admitWindow dedupes the overlap. */
export const OVERLAP_MS = 5 * MINUTE;
/** Maximum span of one positions read. */
export const MAX_WINDOW_MS = 6 * 60 * MINUTE;

/** Events confirmed longer ago than this are marked handled but never emailed. Same value as alerts.ts MAX_SEND_AGE_MS (locked by test). */
export const STOP_MAX_SEND_AGE_MS = 24 * 60 * MINUTE;

export interface Handled {
  atMs: number;
  how: "queued" | "silent";
  reason?: "baseline" | "clipped" | "stale" | "emails_off" | "no_recipients";
}

export interface StopMark {
  /** Wall time the worker first saw the stop; events confirmed before it are never emailed. */
  baselineMs: number;
  arrival: Handled | null;
  departure: Handled | null;
}

export interface StopTrackState {
  v: 1;
  fingerprint: string;
  /** Upper bound (ms) of the positions actually read and folded. */
  readToMs: number;
  acc: StopsAccumulator;
  marks: Record<string, StopMark>;
}

/** A planned stop as stored: the WKT is parsed here, null when absent or unsupported. */
export interface TrackedStop {
  id: number;
  position: number;
  areaWkt: string | null;
}

export interface StopProgressEntry {
  stopId: number;
  status: "pending" | "inside" | "completed";
  supported: boolean;
  arrivalAt: string | null;
  arrivalClipped: boolean;
  departureAt: string | null;
  extraVisits: { arrivalAt: string; departureAt: string | null }[];
}

export interface StopProgress {
  stops: StopProgressEntry[];
}

const newMark = (baselineMs: number): StopMark => ({ baselineMs, arrival: null, departure: null });

/** Stable identity of the plan: sorted [id, WKT] pairs plus the dwell threshold. Position is excluded on purpose. */
export function planFingerprint(stops: readonly TrackedStop[], minDwellMs: number): string {
  const pairs = stops.map((s): [number, string | null] => [s.id, s.areaWkt]).sort((a, b) => a[0] - b[0]);
  return createHash("sha256").update(JSON.stringify({ m: minDwellMs, s: pairs })).digest("hex");
}

function toPlanned(stops: readonly TrackedStop[]): PlannedStop[] {
  return [...stops]
    .sort((a, b) => a.position - b.position || a.id - b.id)
    .map((s) => {
      const parsed = s.areaWkt === null ? null : parseWkt(s.areaWkt);
      return { id: s.id, position: s.position, area: parsed && parsed.ok ? parsed.area : null };
    });
}

export function initTrack(stops: readonly TrackedStop[], startedAt: string, nowMs: number, minDwellMs: number = DEFAULT_MIN_DWELL_MS): StopTrackState {
  // endMs starts at the start: advance() moves it to the upper bound of each read.
  const acc = initStops(toPlanned(stops), startedAt, startedAt, { minDwellMs });
  const marks: Record<string, StopMark> = {};
  for (const s of stops) marks[String(s.id)] = newMark(nowMs);
  return { v: 1, fingerprint: planFingerprint(stops, minDwellMs), readToMs: acc.startMs, acc, marks };
}

/**
 * Aligns the state with the current plan. Same fingerprint and same start: keep everything, only refresh positions. Changed
 * fingerprint or an edited `startedAt`: new
 * accumulator from startedAt (readToMs = start), marks of kept stops survive, new stops get baselineMs = nowMs, removed
 * stops are dropped.
 */
export function reconcilePlan(state: StopTrackState | null, stops: readonly TrackedStop[], startedAt: string, nowMs: number, minDwellMs: number = DEFAULT_MIN_DWELL_MS): StopTrackState {
  if (!state) return initTrack(stops, startedAt, nowMs, minDwellMs);
  const fingerprint = planFingerprint(stops, minDwellMs);
  // startedAt is not in the fingerprint: an edited start must also rebuild (marks are carried over by stopId below).
  if (fingerprint === state.fingerprint && state.acc.startMs === Date.parse(startedAt)) {
    const position = new Map(stops.map((s) => [s.id, s.position]));
    const states = state.acc.states.map((s) => ({ ...s, stop: { ...s.stop, position: position.get(s.stop.id) ?? s.stop.position } }));
    states.sort((a, b) => a.stop.position - b.stop.position || a.stop.id - b.stop.id);
    return { ...state, acc: { ...state.acc, states } };
  }
  const fresh = initTrack(stops, startedAt, nowMs, minDwellMs);
  const marks: Record<string, StopMark> = {};
  for (const [id, mark] of Object.entries(fresh.marks)) marks[id] = state.marks[id] ?? mark;
  return { ...fresh, marks };
}

/** The next positions read, or null when nothing new can be read yet. */
export function nextRange(state: StopTrackState, nowMs: number): { fromMs: number; toMs: number } | null {
  const fromMs = Math.max(state.acc.startMs, state.readToMs - OVERLAP_MS);
  const toMs = Math.min(nowMs, fromMs + MAX_WINDOW_MS);
  if (toMs <= state.readToMs) return null;
  return { fromMs, toMs };
}

/** Folds one window read up to `toMs` into a NEW state. Overlap with earlier windows is deduped by the fold. */
export function advance(state: StopTrackState, window: readonly PositionInput[], toMs: number): StopTrackState {
  const endMs = Math.max(state.acc.endMs, toMs);
  const acc = foldStops({ ...state.acc, endMs }, window);
  return { ...state, acc, readToMs: Math.max(state.readToMs, toMs) };
}

/** Qualifying visits per stop (plan order), in the exact shape and with the same flags as `finishStops`. */
export function visitsOf(state: StopTrackState): StopVisit[][] {
  const { acc } = state;
  return acc.states.map((s) => {
    const tail = s.visits[s.visits.length - 1];
    return s.visits
      .filter((v) => v.departureMs - v.arrivalMs >= acc.minDwellMs)
      .map((v) => ({
        arrival: new Date(v.arrivalMs).toISOString(),
        departure: new Date(v.departureMs).toISOString(),
        dwellMs: v.departureMs - v.arrivalMs,
        arrivalClipped: v.arrivalClipped,
        departureClipped: v === tail && s.inside,
      }));
  });
}

/** Per-stop progress for the screen. `completed` requires the departure to have been handled (queued or silent). */
export function progressOf(state: StopTrackState): StopProgress {
  const visits = visitsOf(state);
  const stops = state.acc.states.map((s, i): StopProgressEntry => {
    const [first, ...rest] = visits[i]!;
    const completed = state.marks[String(s.stop.id)]?.departure != null;
    const open = (v: StopVisit) => (v.departureClipped ? null : v.departure);
    return {
      stopId: s.stop.id,
      status: !first ? "pending" : completed ? "completed" : "inside",
      supported: s.stop.area !== null,
      arrivalAt: first ? first.arrival : null,
      arrivalClipped: first ? first.arrivalClipped : false,
      departureAt: first && completed ? first.departure : null,
      extraVisits: rest.map((v) => ({ arrivalAt: v.arrival, departureAt: open(v) })),
    };
  });
  return { stops };
}

/** A first-visit event to email. Silent events only update the marks and are not returned. */
export interface StopEvent {
  kind: "arrival" | "departure";
  stopId: number;
  arrivalMs: number;
  /** Last in-area fix of the visit; null for an arrival event. */
  departureMs: number | null;
  /** Instant the event became true: arrival = arrival + min dwell, departure = last in-area fix + merge gap. */
  confirmedMs: number;
}

export interface DetectOptions {
  emailsOn: boolean;
  hasRecipients: boolean;
  nowMs: number;
}

/**
 * Detects first-visit arrival/departure events and records them in the marks (never revisits: those only show up as
 * `extraVisits`). Returns a NEW state plus the events that must be emailed. Evaluated "as of" `readToMs` (the data
 * actually read), never the wall clock, so nothing is confirmed on data not yet read. Idempotent: an event whose mark is
 * set is skipped. Silent reason precedence: clipped, baseline, stale, emails_off, no_recipients.
 */
export function detect(state: StopTrackState, opts: DetectOptions): { state: StopTrackState; events: StopEvent[] } {
  const { acc } = state;
  const evalMs = state.readToMs;
  const marks: Record<string, StopMark> = { ...state.marks };
  const events: StopEvent[] = [];

  const handle = (mark: StopMark, confirmedMs: number, clipped: boolean): Handled => {
    const silent = (reason: NonNullable<Handled["reason"]>): Handled => ({ atMs: confirmedMs, how: "silent", reason });
    if (clipped) return silent("clipped");
    if (confirmedMs < mark.baselineMs) return silent("baseline");
    if (opts.nowMs - confirmedMs > STOP_MAX_SEND_AGE_MS) return silent("stale");
    if (!opts.emailsOn) return silent("emails_off");
    if (!opts.hasRecipients) return silent("no_recipients");
    return { atMs: confirmedMs, how: "queued" };
  };

  for (const s of acc.states) {
    const key = String(s.stop.id);
    let mark = marks[key] ?? { baselineMs: opts.nowMs, arrival: null, departure: null };
    const v0 = s.visits.find((v) => v.departureMs - v.arrivalMs >= acc.minDwellMs);
    if (!v0 || (mark.arrival && mark.departure)) {
      marks[key] = mark;
      continue;
    }
    if (!mark.arrival) {
      const confirmedMs = v0.arrivalMs + acc.minDwellMs;
      const arrival = handle(mark, confirmedMs, v0.arrivalClipped);
      mark = { ...mark, arrival };
      if (arrival.how === "queued") events.push({ kind: "arrival", stopId: s.stop.id, arrivalMs: v0.arrivalMs, departureMs: null, confirmedMs });
    }
    if (!mark.departure) {
      const laterVisit = s.visits[s.visits.length - 1] !== v0;
      const left = laterVisit || (!s.inside && evalMs - v0.departureMs > MERGE_GAP_MS);
      if (left) {
        const confirmedMs = v0.departureMs + MERGE_GAP_MS;
        const departure = handle(mark, confirmedMs, false);
        mark = { ...mark, departure };
        if (departure.how === "queued") events.push({ kind: "departure", stopId: s.stop.id, arrivalMs: v0.arrivalMs, departureMs: v0.departureMs, confirmedMs });
      }
    }
    marks[key] = mark;
  }
  return { state: { ...state, marks }, events };
}
