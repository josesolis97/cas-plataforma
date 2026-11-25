// The `stops` section of a v2 trip snapshot, and the comparison that tells a close whether the stop plan it evaluated
// is still the stored one. Pure: no I/O.

import { MERGE_GAP_MS, type StopResult, type StopStatus, type StopTemp, type StopsFinished } from "./stopvisits";
import type { TripStop } from "./trips-store";

const MINUTE = 60_000;
const round2 = (x: number) => Math.round(x * 100) / 100;

export interface StopVisitSnapshot {
  arrival: string;
  departure: string;
  dwellMinutes: number;
  arrivalClipped: boolean;
  departureClipped: boolean;
}

export interface StopSnapshot {
  stopId: number;
  position: number;
  geofenceId: number;
  /** Frozen at planning; later renames in Traccar never reach it. */
  name: string;
  status: StopStatus;
  firstArrival: string | null;
  lastDeparture: string | null;
  visitCount: number;
  totalDwellMinutes: number;
  /** The first stay was already running at the first usable fix. */
  arrivalClipped: boolean;
  /** The last stay was still running at the last usable fix. */
  departureClipped: boolean;
  outOfSequence: boolean;
  visits: StopVisitSnapshot[];
  /** Informational only; null unless the stop was visited. */
  temp: StopTemp | null;
  linkedRemitoIds: number[];
}

export interface StopsSection {
  minDwellMinutes: number;
  mergeGapMinutes: number;
  /** Ids of the stops flagged out of sequence. */
  outOfSequence: number[];
  items: StopSnapshot[];
}

export interface RemitoLink {
  remitoId: number;
  stopId: number;
}

/** What a close needs to know about the plan: the stored stops and which remito belongs to which stop. */
export interface StopPlan {
  stops: readonly TripStop[];
  links: readonly RemitoLink[];
}

/** The persistable stops section, in planned order, from the finished fold and the stored stops/links it was built from. */
export function buildStopsSection(finished: StopsFinished, stops: readonly TripStop[], links: readonly RemitoLink[]): StopsSection {
  const byId = new Map(stops.map((s) => [s.id, s]));
  const items: StopSnapshot[] = finished.stops
    .map((r: StopResult) => {
      const stored = byId.get(r.stopId)!;
      const first = r.visits[0];
      const last = r.visits[r.visits.length - 1];
      return {
        stopId: r.stopId,
        position: r.position,
        geofenceId: stored.geofenceId,
        name: stored.name,
        status: r.status,
        firstArrival: r.firstArrival,
        lastDeparture: r.lastDeparture,
        visitCount: r.visitCount,
        totalDwellMinutes: round2(r.totalDwellMs / MINUTE),
        arrivalClipped: first?.arrivalClipped ?? false,
        departureClipped: last?.departureClipped ?? false,
        outOfSequence: r.outOfSequence,
        visits: r.visits.map((v) => ({ arrival: v.arrival, departure: v.departure, dwellMinutes: round2(v.dwellMs / MINUTE), arrivalClipped: v.arrivalClipped, departureClipped: v.departureClipped })),
        temp: r.temp,
        linkedRemitoIds: links.filter((l) => l.stopId === r.stopId).map((l) => l.remitoId).sort((a, b) => a - b),
      };
    })
    .sort((a, b) => a.position - b.position || a.stopId - b.stopId);
  return {
    minDwellMinutes: finished.minDwellMs / MINUTE,
    mergeGapMinutes: MERGE_GAP_MS / MINUTE,
    outOfSequence: items.filter((i) => i.outOfSequence).map((i) => i.stopId),
    items,
  };
}

/** Same stops (id, position, area) in the same order and the same remito links; names and timestamps do not matter. */
export function samePlan(a: StopPlan, b: StopPlan): boolean {
  if (a.stops.length !== b.stops.length || a.links.length !== b.links.length) return false;
  if (!a.stops.every((s, i) => s.id === b.stops[i]!.id && s.position === b.stops[i]!.position && s.area === b.stops[i]!.area)) return false;
  const key = (l: RemitoLink) => `${l.remitoId}:${l.stopId}`;
  const mine = a.links.map(key).sort();
  const theirs = b.links.map(key).sort();
  return mine.every((k, i) => k === theirs[i]);
}
