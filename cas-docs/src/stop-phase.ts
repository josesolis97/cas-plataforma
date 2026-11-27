import { parseRecipients } from "./alert-email";
import { AlertReaderError, type AlertDevice, type AlertReader } from "./alert-reader";
import type { LogFn } from "./log";
import type { StopAlertStore, StopTrip } from "./stop-alert-store";
import { advance, detect, nextRange, progressOf, reconcilePlan, type StopTrackState } from "./stop-alerts";

/** The whole stop phase gives up starting new work after this long (wall time, injected clock). */
export const STOP_PHASE_BUDGET_MS = 30_000;
/** Windows of up to 6 h read per trip per cycle; a longer backlog is caught up over several cycles. */
export const STOP_MAX_WINDOWS_PER_TRIP = 4;

export interface StopPhaseDeps {
  reader: Pick<AlertReader, "positionsRange">;
  store: StopAlertStore;
  /** Shared with the temperature cycle: one device list per run. */
  devices: () => Promise<AlertDevice[]>;
  log: LogFn;
  now: () => number;
  halted: () => boolean;
}

const iso = (ms: number): string => new Date(ms).toISOString();
const errorName = (error: unknown): string => (error instanceof Error ? error.name : typeof error);

/** auth and aborted end the whole cycle through the worker's backoff, exactly like a temperature read failure. */
const rethrows = (error: unknown): boolean => error instanceof AlertReaderError && (error.kind === "auth" || error.kind === "aborted");

function isTrackState(value: unknown): value is StopTrackState {
  if (typeof value !== "object" || value === null) return false;
  const s = value as Partial<StopTrackState>;
  return s.v === 1 && typeof s.fingerprint === "string" && typeof s.readToMs === "number" && typeof s.acc === "object" && s.acc !== null && typeof s.marks === "object" && s.marks !== null;
}

function readFailed(log: LogFn, tripId: number | null, error: unknown): void {
  const fields: Record<string, unknown> = tripId === null ? {} : { tripId };
  if (error instanceof AlertReaderError) {
    fields.kind = error.kind;
    if (error.status !== undefined) fields.status = error.status;
  } else {
    fields.errorName = errorName(error);
  }
  log("warn", "docs.stopalert.read_failed", fields);
}

/**
 * Stop phase of the alert cycle: for every open trip with planned stops, fold the new positions into the persisted
 * tracker, mark the first-visit events and save the state and the derived progress. This slice never enqueues or sends
 * email (`emailsOn` is false, so events are marked silent). Logs carry ids and counts only.
 */
export async function runStopPhase(deps: StopPhaseDeps): Promise<void> {
  const { store, log } = deps;
  const phaseStartMs = deps.now();
  for (const tripId of store.discardOrphans()) log("info", "docs.stopalert.discarded", { tripId, reason: "closed_or_deleted" });
  const trips = store.openTripsForStops();
  if (trips.length === 0) return;

  let devices: Map<number, AlertDevice>;
  try {
    devices = new Map((await deps.devices()).map((d) => [d.id, d]));
  } catch (error) {
    if (rethrows(error)) throw error;
    readFailed(log, null, error);
    return;
  }

  for (const [index, trip] of trips.entries()) {
    if (deps.halted()) return;
    if (deps.now() - phaseStartMs >= STOP_PHASE_BUDGET_MS) {
      log("info", "docs.stopalert.budget_exhausted", { evaluated: index, remaining: trips.length - index });
      return;
    }
    try {
      const hasRecipients = parseRecipients(devices.get(trip.deviceId)?.alertEmails ?? null).valid.length > 0;
      if ((await evaluateTrip(deps, trip, hasRecipients, phaseStartMs)) === "end") return;
    } catch (error) {
      if (rethrows(error)) throw error;
      // Ids and the error class only: a message may carry data from the row.
      log("error", "docs.stopalert.trip_failed", { tripId: trip.id, errorName: errorName(error) });
    }
  }
}

async function evaluateTrip(deps: StopPhaseDeps, trip: StopTrip, hasRecipients: boolean, phaseStartMs: number): Promise<"continue" | "end"> {
  const { store, log } = deps;
  const nowMs = deps.now();
  const saved = store.readState(trip.id);
  if (saved.invalid || (saved.state !== null && !isTrackState(saved.state))) {
    // Never reset: a fresh state would re-create the baselines and could hide or repeat events.
    log("warn", "docs.stopalert.state_invalid", { tripId: trip.id });
    return "continue";
  }
  const previous = saved.state as StopTrackState | null;
  let state = reconcilePlan(previous, trip.stops, trip.startedAt, nowMs);
  if (previous && (state.fingerprint !== previous.fingerprint || state.acc.startMs !== previous.acc.startMs)) {
    log("info", "docs.stopalert.rebuilt", { tripId: trip.id, stopCount: trip.stops.length });
  }

  let windows = 0;
  let failure: unknown = null;
  let budgetHit = false;
  while (windows < STOP_MAX_WINDOWS_PER_TRIP) {
    const range = nextRange(state, nowMs);
    if (!range) break;
    if (windows > 0 && deps.now() - phaseStartMs >= STOP_PHASE_BUDGET_MS) {
      budgetHit = true;
      break;
    }
    try {
      const positions = await deps.reader.positionsRange(trip.deviceId, iso(range.fromMs), iso(range.toMs));
      state = advance(state, positions, range.toMs);
    } catch (error) {
      failure = error;
      break;
    }
    windows++;
  }

  // Windows folded before a failure are kept: the marks and the cursor are saved either way.
  const { state: detected } = detect(state, { emailsOn: false, hasRecipients, nowMs });
  for (const [stopId, mark] of Object.entries(detected.marks)) {
    for (const kind of ["arrival", "departure"] as const) {
      const handled = mark[kind];
      if (handled && !state.marks[stopId]?.[kind]) log("info", "docs.stopalert.silenced", { tripId: trip.id, stopId: Number(stopId), kind, reason: handled.reason });
    }
  }
  // W2: the progress is overwritten only once the fold caught up; while catching up the previous one stays.
  const caughtUp = nextRange(detected, nowMs) === null;
  store.tx(() => store.upsert(trip.id, detected, caughtUp ? progressOf(detected) : undefined, iso(nowMs)));

  if (failure !== null) {
    if (rethrows(failure)) throw failure;
    readFailed(log, trip.id, failure);
    // A transient failure ends the phase for this cycle; a protocol failure only skips this trip.
    return failure instanceof AlertReaderError && failure.kind === "transient" ? "end" : "continue";
  }
  if (budgetHit) {
    log("info", "docs.stopalert.budget_exhausted", { tripId: trip.id, windows });
    return "end";
  }
  return "continue";
}
