import type { AlertKind, AlertLine } from "./alert-store";
import { sanitizeTemp } from "./tripsnapshot";

/** Pure per-trip alert state machine: no I/O, no clock (the caller injects `nowMs`). */

export const SUSTAIN_MS = 5 * 60_000;
export const NO_DATA_MS = 15 * 60_000;
export const REPEAT_MS = 30 * 60_000;
export const STALE_GAP_MS = 10 * 60_000;
export const CAP = 10;

export type Phase = "normal" | "pending" | "excursion" | "no_data";
const PHASES: readonly Phase[] = ["normal", "pending", "excursion", "no_data"];

/** Persisted per-trip state (one episode at a time, one shared cap). Times are epoch ms. */
export interface MachineState {
  v: 1;
  phase: Phase;
  /** Excursion: first violating fix. No data: reference time of the silence. */
  since: number | null;
  episodeSeq: number;
  /** An alert of the CURRENT episode was actually sent (set only by `onSendSuccess`). */
  alertSent: boolean;
  /** Alert emails actually sent for the trip (never recoveries); drives the cap. */
  counted: number;
  /** Wall clock of the last successful alert send, or of the last skipped attempt (no recipients). */
  lastNotifiedAt: number | null;
  lastValidFixTime: number | null;
  lastValue: number | null;
  violated: AlertLine[];
  /** Monotonic counter for dedupe keys. */
  seq: number;
  cappedLogged: boolean;
}

export interface MachinePosition {
  fixTime: number;
  serverTime: number | null;
  attributes: Record<string, unknown>;
}

export interface EvaluateInput {
  /** Saved state (parsed JSON) or `null`. Anything malformed is treated as a fresh state. */
  state: unknown;
  trip: { id: number; startedAt: string; coldLines: AlertLine[] };
  /** Latest position of the trip's device, `null` when there is none. */
  position: MachinePosition | null;
  nowMs: number;
  /** At least one valid recipient resolved for the device. */
  hasRecipients: boolean;
  /** Episode of every alert row (not recoveries) still waiting in the outbox for this trip. */
  pendingAlertEpisodes: number[];
}

/** What the worker must enqueue; the template (PR4) renders it. */
export interface AlertIntent {
  tripId: number;
  kind: AlertKind;
  episodeSeq: number;
  seq: number;
  dedupeKey: string;
  violated: AlertLine[];
  tempC: number | null;
  fixTime: number | null;
  since: number | null;
  /** "aviso N de 10" for alerts; null for recoveries. */
  notice: number | null;
}

export interface MachineEvent {
  name: "capped" | "no_recipients";
  tripId: number;
}

export interface EvaluateResult {
  state: MachineState | null;
  /** Delete the unsent outbox rows of these episodes BEFORE enqueuing `alerts`. */
  dropEpisodes: number[];
  alerts: AlertIntent[];
  events: MachineEvent[];
}

const fresh = (): MachineState => ({
  v: 1,
  phase: "normal",
  since: null,
  episodeSeq: 0,
  alertSent: false,
  counted: 0,
  lastNotifiedAt: null,
  lastValidFixTime: null,
  lastValue: null,
  violated: [],
  seq: 0,
  cappedLogged: false,
});

const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);

/** Defensive parse of the saved JSON; `null` when it is not a usable v1 state. */
export function parseState(raw: unknown): MachineState | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.v !== 1 || !PHASES.includes(r.phase as Phase)) return null;
  const episodeSeq = num(r.episodeSeq);
  const counted = num(r.counted);
  if (episodeSeq === null || counted === null || typeof r.alertSent !== "boolean") return null;
  return {
    v: 1,
    phase: r.phase as Phase,
    since: num(r.since),
    episodeSeq,
    alertSent: r.alertSent,
    counted,
    lastNotifiedAt: num(r.lastNotifiedAt),
    lastValidFixTime: num(r.lastValidFixTime),
    lastValue: num(r.lastValue),
    violated: Array.isArray(r.violated) ? (r.violated as AlertLine[]).map((l) => ({ ...l })) : [],
    seq: num(r.seq) ?? 0,
    cappedLogged: r.cappedLogged === true,
  };
}

/**
 * Applies a successfully SENT email to the state (the only place `counted` and `alertSent` change).
 * Recoveries change nothing. An alert always counts toward the cap, but it only makes the current
 * episode recovery-eligible when it belongs to it.
 */
export function onSendSuccess(raw: unknown, sent: { kind: AlertKind; episodeSeq: number }, nowMs: number): unknown {
  const st = parseState(raw);
  if (!st || sent.kind.endsWith("_recovered")) return raw;
  st.counted += 1;
  if (sent.episodeSeq === st.episodeSeq && (st.phase === "excursion" || st.phase === "no_data")) {
    st.alertSent = true;
    st.lastNotifiedAt = nowMs;
  }
  return st;
}

export function evaluate(input: EvaluateInput): EvaluateResult {
  const { trip, nowMs } = input;
  const prev = parseState(input.state);
  const st: MachineState = prev ?? fresh();
  const out: EvaluateResult = { state: st, dropEpisodes: [], alerts: [], events: [] };
  const lines = trip.coldLines.filter((l) => Number.isFinite(l.tempMin) && Number.isFinite(l.tempMax));

  // A reading counts only when sanitizeTemp accepts it and its fix (min of fix/server time) is fresh.
  const pos = input.position;
  const temp = pos ? sanitizeTemp(pos.attributes?.temp1) : null;
  const fix = pos ? Math.min(pos.fixTime, pos.serverTime ?? Infinity) : NaN;
  // A fix older than the last valid one (out of order or clock going back) is ignored like a duplicate: it must
  // never recover an excursion or change the reported temperature.
  const outOfOrder = st.lastValidFixTime !== null && fix < st.lastValidFixTime;
  const value = temp && temp.ok && Number.isFinite(fix) && !outOfOrder && nowMs - fix <= STALE_GAP_MS ? temp.value : null;
  if (value !== null) {
    st.lastValidFixTime = fix;
    st.lastValue = value;
  }

  const queue = (kind: AlertKind, episodeSeq: number, since: number | null, violated: AlertLine[], notice: number | null) => {
    st.seq += 1;
    out.alerts.push({
      tripId: trip.id,
      kind,
      episodeSeq,
      seq: st.seq,
      dedupeKey: `${trip.id}:${episodeSeq}:${kind}:${st.seq}`,
      violated: violated.map((l) => ({ ...l })),
      tempC: st.lastValue,
      fixTime: st.lastValidFixTime,
      since,
      notice,
    });
  };

  /** Ends the current excursion/no_data episode; sends a recovery only when asked AND an alert was really sent. */
  const endEpisode = (withRecovery: boolean) => {
    if (st.phase === "excursion" || st.phase === "no_data") {
      out.dropEpisodes.push(st.episodeSeq);
      if (withRecovery && st.alertSent) {
        if (!input.hasRecipients) out.events.push({ name: "no_recipients", tripId: trip.id });
        else queue(st.phase === "excursion" ? "excursion_recovered" : "no_data_recovered", st.episodeSeq, st.since, st.violated, null);
      }
    }
    st.phase = "normal";
    st.since = null;
    st.alertSent = false;
    st.lastNotifiedAt = null;
    st.violated = [];
  };

  // Edited to no cold-chain line: stop evaluating; the episode ends per R6 and the state resets (cap count kept).
  if (lines.length === 0) {
    if (!prev) return { ...out, state: null };
    endEpisode(true);
    return out;
  }

  let isNew = false;
  const startEpisode = (phase: "excursion" | "no_data", since: number) => {
    st.episodeSeq += 1;
    st.phase = phase;
    st.since = since;
    st.alertSent = false;
    st.lastNotifiedAt = null;
    isNew = true;
  };

  if (value !== null) {
    if (st.phase === "no_data") endEpisode(true); // then the same reading is evaluated from normal
    const violated = lines.filter((l) => value < l.tempMin || value > l.tempMax);
    if (violated.length === 0) {
      if (st.phase === "excursion") endEpisode(true);
      st.phase = "normal";
      st.since = null;
      st.violated = [];
    } else {
      st.violated = violated;
      if (st.phase === "normal") {
        st.phase = "pending";
        st.since = fix;
      } else if (st.phase === "pending" && st.since !== null && fix - st.since >= SUSTAIN_MS) {
        startEpisode("excursion", st.since);
      }
    }
  }

  // No valid reading for NO_DATA (on fixTime; the trip start when there never was one).
  if (st.phase !== "no_data") {
    const ref = st.lastValidFixTime ?? Date.parse(trip.startedAt);
    if (Number.isFinite(ref) && nowMs - ref >= NO_DATA_MS) {
      endEpisode(false); // an excursion ends here WITHOUT recovery: the temperature is unknown
      startEpisode("no_data", ref);
    }
  }

  if (st.phase !== "excursion" && st.phase !== "no_data") return out;

  const pendingRows = input.pendingAlertEpisodes.filter((e) => !out.dropEpisodes.includes(e)).length;
  const due = isNew || (pendingRows === 0 && (st.lastNotifiedAt === null || nowMs - st.lastNotifiedAt >= REPEAT_MS));
  if (!due) return out;

  if (st.counted + pendingRows >= CAP) {
    if (!st.cappedLogged) {
      st.cappedLogged = true;
      out.events.push({ name: "capped", tripId: trip.id });
    }
    return out;
  }
  if (!input.hasRecipients) {
    // Keep the cadence (no retry storm); nothing is queued and nothing counts.
    st.lastNotifiedAt = nowMs;
    out.events.push({ name: "no_recipients", tripId: trip.id });
    return out;
  }
  const base = st.phase;
  queue(st.alertSent ? (`${base}_repeat` as AlertKind) : base, st.episodeSeq, st.since, st.violated, st.counted + pendingRows + 1);
  return out;
}
