import type { Baseline, Meter } from "./store";

/** The closed segment of a trip meter, before it gets an id and an author. */
export interface TripDraft {
  startedAt: string;
  endedAt: string;
  startKm: number;
  endKm: number;
  /** Null when the odometer source changed since the baseline: no trustworthy number exists, so none is invented. */
  km: number | null;
  source: string;
  /** True when the baseline and the closing reading come from different odometer sources. */
  sourceMismatch: boolean;
  /** True when the odometer went backwards and km was forced to 0. */
  clamped: boolean;
  /** Fix time of the position used as the closing reading. */
  endedPositionAt: string | null;
}

export const round3 = (n: number): number => Math.round(n * 1000) / 1000;

/** Partial km of an open segment given the current reading; null when it cannot be compared. */
export function partial(baselineKm: number | null, baselineSource: string | null, cur: { km: number; source: string } | null): {
  partialKm: number | null;
  sourceMismatch: boolean;
  clamped: boolean;
} {
  if (baselineKm === null || cur === null) return { partialKm: null, sourceMismatch: false, clamped: false };
  if (baselineSource !== cur.source) return { partialKm: null, sourceMismatch: true, clamped: false };
  const raw = cur.km - baselineKm;
  return { partialKm: round3(Math.max(0, raw)), sourceMismatch: false, clamped: raw < 0 };
}

/** Closes the open segment: from the meter's baseline to the reading `end`, with the shared partial rules. */
export function closeSegment(meter: Meter, end: Baseline, endedAt: string): TripDraft {
  if (meter.baselineKm === null || meter.baselineSource === null) throw new Error("The meter has no baseline to close");
  const p = partial(meter.baselineKm, meter.baselineSource, end);
  return {
    startedAt: meter.baselineAt,
    endedAt,
    startKm: meter.baselineKm,
    endKm: end.km,
    km: p.partialKm,
    source: meter.baselineSource,
    sourceMismatch: p.sourceMismatch,
    clamped: p.clamped,
    endedPositionAt: end.positionAt ?? null,
  };
}
