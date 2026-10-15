import type { Baseline, Meter } from "./store";

/** The closed segment of a trip meter, before it gets an id and an author. */
export interface TripDraft {
  startedAt: string;
  endedAt: string;
  startKm: number;
  endKm: number;
  km: number;
  source: string;
  /** True when the baseline and the closing reading come from different odometer sources (value is unreliable). */
  sourceMismatch: boolean;
}

/**
 * Closes the open segment: from the meter's baseline to the reading `end`. Negative deltas (odometer reset or
 * source change) are clamped to 0, same rule as the daily snapshots.
 */
export function closeSegment(meter: Meter, end: Baseline, endedAt: string): TripDraft {
  if (meter.baselineKm === null || meter.baselineSource === null) throw new Error("The meter has no baseline to close");
  return {
    startedAt: meter.baselineAt,
    endedAt,
    startKm: meter.baselineKm,
    endKm: end.km,
    km: Math.max(0, end.km - meter.baselineKm),
    source: meter.baselineSource,
    sourceMismatch: meter.baselineSource !== end.source,
  };
}
