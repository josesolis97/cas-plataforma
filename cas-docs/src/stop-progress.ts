// Read-side view of the saved stop progress (written by the worker's stop phase). Pure: it only merges the saved JSON
// with the CURRENT planned stops, so the API never recomputes visits and never calls Traccar.

import type { StopProgressEntry } from "./stop-alerts";

export interface StopProgressSummary {
  completed: number;
  total: number;
}

export interface StopProgressDetail {
  /** `false` when the worker has not saved progress for the trip yet (or it is unreadable): the planned stops still come from the trip. */
  available: boolean;
  updatedAt: string | null;
  stops: StopProgressEntry[];
}

/** What the view needs of a planned stop. */
export interface PlannedStopRef {
  id: number;
  /** Whether the stored geometry can be evaluated (`shape` is not null). */
  supported: boolean;
}

export interface SavedProgress {
  progress: unknown;
  updatedAt: string;
}

const STATUSES = new Set(["pending", "inside", "completed"]);
const text = (v: unknown): string | null => (typeof v === "string" ? v : null);

function toEntry(raw: unknown): StopProgressEntry | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.stopId !== "number" || typeof r.status !== "string" || !STATUSES.has(r.status)) return null;
  const extra = Array.isArray(r.extraVisits) ? r.extraVisits : [];
  const extraVisits = extra.flatMap((v): { arrivalAt: string; departureAt: string | null }[] => {
    const o = typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
    const arrivalAt = text(o.arrivalAt);
    return arrivalAt === null ? [] : [{ arrivalAt, departureAt: text(o.departureAt) }];
  });
  return {
    stopId: r.stopId,
    status: r.status as StopProgressEntry["status"],
    supported: r.supported !== false,
    arrivalAt: text(r.arrivalAt),
    arrivalClipped: r.arrivalClipped === true,
    departureAt: text(r.departureAt),
    extraVisits,
  };
}

/** Entries by stop id, or null when the saved JSON does not have the expected shape. */
function entriesOf(saved: SavedProgress | undefined): Map<number, StopProgressEntry> | null {
  const p = saved?.progress;
  if (typeof p !== "object" || p === null || !Array.isArray((p as { stops?: unknown }).stops)) return null;
  const out = new Map<number, StopProgressEntry>();
  for (const raw of (p as { stops: unknown[] }).stops) {
    const entry = toEntry(raw);
    if (entry) out.set(entry.stopId, entry);
  }
  return out;
}

/** List item: null without planned stops or without usable saved progress. `total` follows the CURRENT plan. */
export function summaryView(saved: SavedProgress | undefined, stops: readonly PlannedStopRef[]): StopProgressSummary | null {
  const entries = entriesOf(saved);
  if (entries === null || stops.length === 0) return null;
  return { completed: stops.filter((s) => entries.get(s.id)?.status === "completed").length, total: stops.length };
}

/** Detail: one entry per CURRENT planned stop in plan order; a stop the tracker does not know yet is pending. */
export function detailView(saved: SavedProgress | undefined, stops: readonly PlannedStopRef[]): StopProgressDetail {
  const entries = entriesOf(saved);
  if (entries === null || !saved) return { available: false, updatedAt: null, stops: [] };
  return {
    available: true,
    updatedAt: saved.updatedAt,
    stops: stops.map((s) => entries.get(s.id) ?? { stopId: s.id, status: "pending", supported: s.supported, arrivalAt: null, arrivalClipped: false, departureAt: null, extraVisits: [] }),
  };
}
