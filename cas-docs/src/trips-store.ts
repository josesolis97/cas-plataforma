import type { DatabaseSync } from "node:sqlite";
import { StopAlertStore } from "./stop-alert-store";
import { detailView, summaryView, type PlannedStopRef, type StopProgressDetail, type StopProgressSummary } from "./stop-progress";
import { samePlan, type StopPlan, type StopsSection } from "./stopsnapshot";
import type { LineResult } from "./tripsnapshot";

/** Most proof files one remito can hold. */
export const MAX_REMITO_FILES = 10;

/** Most planned stops one trip can hold. */
export const MAX_STOPS = 25;

/** Most rows a multi-unit trip list returns before it reports `truncated`. */
export const MAX_TRIP_LIST = 500;

export const LIMITS = { notes: 500, number: 64, customer: 120, destination: 120, product: 120, unit: 16, lot: 64 } as const;

export class TripOpenExistsError extends Error {}
export class TripClosedError extends Error {}
export class TooManyFilesError extends Error {}
/** The storage id is already linked to a remito file (a UUID collision or a replayed id). */
export class DuplicateFileError extends Error {}

/** The geofence is already a stop of this trip (`stop_duplicate`). */
export class StopDuplicateError extends Error {}
/** The trip already has `MAX_STOPS` stops (`too_many_stops`). */
export class TooManyStopsError extends Error {}
/** The stop is missing or belongs to another trip than the remito (`invalid_stop`). */
export class InvalidStopError extends Error {}
/** The stop still has remitos linked; they are never unlinked silently (`stop_has_remitos`). */
export class StopHasRemitosError extends Error {}
/** The submitted order is not exactly the trip's stops (`invalid_order`). */
export class InvalidOrderError extends Error {}
/** The stops or remito-stop links changed between the close reading them and committing; nothing was written. */
export class StopsChangedError extends Error {}

export class TripValidationError extends Error {
  constructor(readonly code: "invalid_field" | "invalid_range" | "invalid_lines", message: string) {
    super(message);
  }
}

export interface RemitoFile {
  id: string;
  name: string;
  mime: string;
  size: number;
  uploadedAt: string;
}

export interface RemitoLine {
  id: number;
  position: number;
  product: string;
  quantity: number;
  unit: string | null;
  lot: string | null;
  tempMin: number | null;
  tempMax: number | null;
  /** A line with a required range is cold-chain. */
  coldChain: boolean;
}

export interface Remito {
  id: number;
  tripId: number;
  number: string;
  customer: string;
  destination: string | null;
  notes: string | null;
  lines: RemitoLine[];
  files: RemitoFile[];
  /** The planned stop this remito is linked to; `null` is trip-level. */
  stopId: number | null;
  createdAt: string;
  createdBy: number | null;
  updatedAt: string | null;
  updatedBy: number | null;
}

export type StopShape = "circle" | "polygon";

/** A planned stop with the geofence frozen as it was when added (later edits in Traccar never reach it). */
export interface TripStop {
  id: number;
  tripId: number;
  /** Planned order, dense from 0. */
  position: number;
  geofenceId: number;
  name: string;
  /** The WKT exactly as Traccar stored it. */
  area: string;
  /** `null` when the area is not a supported geometry: it can be planned but never evaluated. */
  shape: StopShape | null;
  addedAt: string;
  addedBy: number | null;
}

/** What a stop is created from; the caller classifies `shape` (see `classifyArea`) before it gets here. */
export interface StopInput {
  geofenceId: number;
  name: string;
  area: string;
  shape: StopShape | null;
}

export interface TripListFilter {
  status?: "open" | "closed";
  /** Only these devices; an empty list matches nothing. Omitted means every device (the caller scopes it). */
  deviceIds?: number[];
  /** Inclusive lower bound on `started_at` (ISO). */
  from?: string;
  /** Exclusive upper bound on `started_at` (ISO). */
  to?: string;
  limit?: number;
}

/** `stopProgress` comes from the saved worker progress only; null when closed, without stops or not evaluated yet. */
export type TripListItem = TripHeader & { remitoCount: number; stopCount: number; stopProgress: StopProgressSummary | null };

export type TripVerdict = "compliant" | "deviation" | "no_data" | "not_applicable" | "insufficient_coverage";

export interface TripHeader {
  id: number;
  deviceId: number;
  startedAt: string;
  closedAt: string | null;
  notes: string | null;
  verdict: TripVerdict | null;
  distanceM: number | null;
  coverage: number | null;
  snapshotVersion: number | null;
  createdAt: string;
  createdBy: number | null;
  closedBy: number | null;
  updatedAt: string | null;
  updatedBy: number | null;
}

export interface Trip extends TripHeader {
  /** Frozen evidence written at close; `null` while the trip is open. */
  snapshot: unknown;
  remitos: Remito[];
  /** Planned stops in order, with the geofence frozen at planning time. */
  stops: TripStop[];
}

export interface LineInput {
  product: string;
  quantity: number;
  unit?: string | null;
  lot?: string | null;
  tempMin?: number | null;
  tempMax?: number | null;
}

export interface RemitoInput {
  number: string;
  customer: string;
  destination?: string | null;
  notes?: string | null;
  lines?: LineInput[];
  /** The stop of the SAME trip this remito is delivered at; absent or null means trip-level. */
  stopId?: number | null;
}

export interface RemitoPatch {
  number?: string;
  customer?: string;
  destination?: string | null;
  notes?: string | null;
  /** `undefined` keeps the lines, an array replaces them all. */
  lines?: LineInput[];
  /** `undefined` keeps the link, `null` clears it, a number links the remito to that stop of its own trip. */
  stopId?: number | null;
}

/**
 * The frozen evidence of a close. The summary (with up to 2016 buckets) arrives ALREADY serialized so the write
 * transaction only stringifies the small per-line results.
 */
export interface ClosedSnapshot {
  summaryJson: string;
  lines: LineResult[];
  /** Required: every new snapshot is v2 and carries the stops section (empty when the trip has no stops). */
  stops: StopsSection;
}

/** What a close writes. `distanceM` null stores NULL. */
export interface CloseData {
  closedAt: string;
  verdict: TripVerdict;
  distanceM: number | null;
  coverage: number | null;
  snapshot: ClosedSnapshot;
  snapshotVersion: number;
}

export interface OpenInput {
  deviceId: number;
  startedAt: string;
  userId: number | null;
  notes?: string | null;
  /** Planned stops created together with the trip (all or nothing). */
  stops?: StopInput[];
}

interface TripRow {
  id: number;
  device_id: number;
  started_at: string;
  closed_at: string | null;
  notes: string | null;
  verdict: TripVerdict | null;
  distance_m: number | null;
  coverage: number | null;
  snapshot: string | null;
  snapshot_version: number | null;
  created_at: string;
  created_by: number | null;
  closed_by: number | null;
  updated_at: string | null;
  updated_by: number | null;
}

interface RemitoRow {
  id: number;
  trip_id: number;
  number: string;
  customer: string;
  destination: string | null;
  notes: string | null;
  created_at: string;
  created_by: number | null;
  updated_at: string | null;
  updated_by: number | null;
}

interface LineRow {
  id: number;
  position: number;
  product: string;
  quantity: number;
  unit: string | null;
  lot: string | null;
  temp_min: number | null;
  temp_max: number | null;
}

interface FileRow {
  file_id: string;
  name: string | null;
  mime: string | null;
  size: number | null;
  uploaded_at: string;
}

interface StopRow {
  id: number;
  trip_id: number;
  position: number;
  geofence_id: number;
  name: string;
  area: string;
  shape: StopShape | null;
  added_at: string;
  added_by: number | null;
}

const toStop = (r: StopRow): TripStop => ({
  id: r.id,
  tripId: r.trip_id,
  position: r.position,
  geofenceId: r.geofence_id,
  name: r.name,
  area: r.area,
  shape: r.shape,
  addedAt: r.added_at,
  addedBy: r.added_by,
});

function toHeader(r: TripRow): TripHeader {
  return {
    id: r.id,
    deviceId: r.device_id,
    startedAt: r.started_at,
    closedAt: r.closed_at,
    notes: r.notes,
    verdict: r.verdict,
    distanceM: r.distance_m,
    coverage: r.coverage,
    snapshotVersion: r.snapshot_version,
    createdAt: r.created_at,
    createdBy: r.created_by,
    closedBy: r.closed_by,
    updatedAt: r.updated_at,
    updatedBy: r.updated_by,
  };
}

/** Trims and bounds a free-text field; blank becomes null, or a ValidationError when the field is required. */
function text(field: keyof typeof LIMITS, value: unknown, required = false): string | null {
  if (value !== null && value !== undefined && typeof value !== "string") throw new TripValidationError("invalid_field", `${field} must be a string`);
  const v = (value ?? "").trim();
  if (v === "") {
    if (required) throw new TripValidationError("invalid_field", `${field} is required`);
    return null;
  }
  if ([...v].length > LIMITS[field]) throw new TripValidationError("invalid_field", `${field} is longer than ${LIMITS[field]} characters`);
  return v;
}

interface CleanLine {
  product: string;
  quantity: number;
  unit: string | null;
  lot: string | null;
  tempMin: number | null;
  tempMax: number | null;
}

function cleanLine(l: LineInput): CleanLine {
  const bad = (m: string) => new TripValidationError("invalid_lines", m);
  const product = text("product", l.product, false);
  if (product === null) throw bad("product is required");
  if (typeof l.quantity !== "number" || !Number.isFinite(l.quantity) || l.quantity <= 0) throw bad("quantity must be a number greater than 0");
  const min = l.tempMin ?? null;
  const max = l.tempMax ?? null;
  if ((min === null) !== (max === null)) throw bad("tempMin and tempMax must be given together");
  if (min !== null && max !== null) {
    if (typeof min !== "number" || typeof max !== "number" || !Number.isFinite(min) || !Number.isFinite(max)) throw bad("the range must be numeric");
    if (min > max) throw new TripValidationError("invalid_range", "tempMin must be less than or equal to tempMax");
  }
  return { product, quantity: l.quantity, unit: text("unit", l.unit), lot: text("lot", l.lot), tempMin: min, tempMax: max };
}

const snapshotJson = (s: ClosedSnapshot): string =>
  `{"summary":${s.summaryJson},"lines":${JSON.stringify(s.lines)},"stops":${JSON.stringify(s.stops)}}`;

/**
 * Trips, remitos, lines and proof files. Shares the connection of `DocsStore` (one file, one `VACUUM INTO` backup).
 * Children are deleted explicitly inside a transaction, never through cascades, so callers get the file ids to drop.
 * Every write to a closed trip throws `TripClosedError`.
 */
export class TripsStore {
  constructor(private readonly db: DatabaseSync) {}

  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // keep the original error
      }
      throw err;
    }
  }

  private tripRow(id: number): TripRow | undefined {
    return this.db.prepare("SELECT * FROM trips WHERE id = ?").get(id) as TripRow | undefined;
  }

  /** The trip row, or throws when it is closed. Null when it does not exist. */
  private openTripRow(id: number): TripRow | null {
    const r = this.tripRow(id);
    if (!r) return null;
    if (r.closed_at !== null) throw new TripClosedError();
    return r;
  }

  private remitoRow(id: number): RemitoRow | undefined {
    return this.db.prepare("SELECT * FROM remitos WHERE id = ?").get(id) as RemitoRow | undefined;
  }

  private remitoFrom(r: RemitoRow): Remito {
    const lines = this.db.prepare("SELECT * FROM remito_lines WHERE remito_id = ? ORDER BY position, id").all(r.id) as unknown as LineRow[];
    const files = this.db.prepare("SELECT * FROM remito_files WHERE remito_id = ? ORDER BY id").all(r.id) as unknown as FileRow[];
    return {
      id: r.id,
      tripId: r.trip_id,
      number: r.number,
      customer: r.customer,
      destination: r.destination,
      notes: r.notes,
      lines: lines.map((l) => ({
        id: l.id,
        position: l.position,
        product: l.product,
        quantity: l.quantity,
        unit: l.unit,
        lot: l.lot,
        tempMin: l.temp_min,
        tempMax: l.temp_max,
        coldChain: l.temp_min !== null,
      })),
      files: files.map((f) => ({ id: f.file_id, name: f.name ?? "", mime: f.mime ?? "", size: f.size ?? 0, uploadedAt: f.uploaded_at })),
      stopId: this.stopIdOfRemito(r.id),
      createdAt: r.created_at,
      createdBy: r.created_by,
      updatedAt: r.updated_at,
      updatedBy: r.updated_by,
    };
  }

  private insertLines(remitoId: number, lines: CleanLine[]): void {
    const ins = this.db.prepare(
      "INSERT INTO remito_lines(remito_id, position, product, quantity, unit, lot, temp_min, temp_max) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    );
    lines.forEach((l, i) => ins.run(remitoId, i, l.product, l.quantity, l.unit, l.lot, l.tempMin, l.tempMax));
  }

  private fileIdsOfRemito(remitoId: number): string[] {
    return (this.db.prepare("SELECT file_id FROM remito_files WHERE remito_id = ? ORDER BY id").all(remitoId) as { file_id: string }[]).map((r) => r.file_id);
  }

  /** Deletes a remito's lines, files and row; returns the file ids so the caller can drop them from disk. */
  private deleteRemito(remitoId: number): string[] {
    const fileIds = this.fileIdsOfRemito(remitoId);
    this.db.prepare("DELETE FROM remito_stops WHERE remito_id = ?").run(remitoId);
    this.db.prepare("DELETE FROM remito_files WHERE remito_id = ?").run(remitoId);
    this.db.prepare("DELETE FROM remito_lines WHERE remito_id = ?").run(remitoId);
    this.db.prepare("DELETE FROM remitos WHERE id = ?").run(remitoId);
    return fileIds;
  }

  open(input: OpenInput, now: Date): Trip {
    const notes = text("notes", input.notes);
    try {
      return this.tx(() => {
        const res = this.db
          .prepare("INSERT INTO trips(device_id, started_at, notes, created_at, created_by) VALUES (?, ?, ?, ?, ?)")
          .run(input.deviceId, input.startedAt, notes, now.toISOString(), input.userId);
        const id = Number(res.lastInsertRowid);
        if (input.stops?.length) this.insertStops(id, 0, input.stops, input.userId, now);
        return this.get(id)!;
      });
    } catch (err) {
      if (/UNIQUE constraint failed: trips\.device_id/.test(String((err as Error).message))) throw new TripOpenExistsError();
      throw err;
    }
  }

  get(id: number): Trip | null {
    const r = this.tripRow(id);
    if (!r) return null;
    const remitos = (this.db.prepare("SELECT * FROM remitos WHERE trip_id = ? ORDER BY id").all(id) as unknown as RemitoRow[]).map((x) => this.remitoFrom(x));
    return { ...toHeader(r), snapshot: r.snapshot === null ? null : JSON.parse(r.snapshot), remitos, stops: this.listStops(id) };
  }

  /** Device of a trip, for the visibility check. Null when the trip does not exist. */
  deviceIdOf(id: number): number | null {
    return this.tripRow(id)?.device_id ?? null;
  }

  /** Device of the trip a remito belongs to. */
  deviceIdOfRemito(remitoId: number): number | null {
    const r = this.db.prepare("SELECT t.device_id FROM remitos r JOIN trips t ON t.id = r.trip_id WHERE r.id = ?").get(remitoId) as
      | { device_id: number }
      | undefined;
    return r?.device_id ?? null;
  }

  /** Newest first; headers only (no snapshot, no remito detail). */
  list(deviceId: number): (TripHeader & { remitoCount: number })[] {
    const rows = this.db
      .prepare(
        "SELECT t.*, (SELECT COUNT(*) FROM remitos r WHERE r.trip_id = t.id) AS remito_count FROM trips t WHERE t.device_id = ? ORDER BY t.started_at DESC, t.id DESC",
      )
      .all(deviceId) as unknown as (TripRow & { remito_count: number })[];
    return rows.map((r) => ({ ...toHeader(r), remitoCount: r.remito_count }));
  }

  private stopRows(tripId: number): StopRow[] {
    return this.db.prepare("SELECT * FROM trip_stops WHERE trip_id = ? ORDER BY position, id").all(tripId) as unknown as StopRow[];
  }

  /** The trip's stops in planned order. */
  listStops(tripId: number): TripStop[] {
    return this.stopRows(tripId).map(toStop);
  }

  /** Adds stops after the existing ones, all or nothing. Null when the trip is gone. */
  addStops(tripId: number, inputs: StopInput[], userId: number | null, now: Date): TripStop[] | null {
    return this.tx(() => {
      if (!this.openTripRow(tripId)) return null;
      const n = (this.db.prepare("SELECT COUNT(*) AS n FROM trip_stops WHERE trip_id = ?").get(tripId) as { n: number }).n;
      return this.insertStops(tripId, n, inputs, userId, now);
    });
  }

  /** Inside a transaction: appends `inputs` after `existing` stops. */
  private insertStops(tripId: number, existing: number, inputs: StopInput[], userId: number | null, now: Date): TripStop[] {
    if (existing + inputs.length > MAX_STOPS) throw new TooManyStopsError();
    const ins = this.db.prepare(
      "INSERT INTO trip_stops(trip_id, position, geofence_id, name, area, shape, added_at, added_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    );
    const added: TripStop[] = [];
    inputs.forEach((s, i) => {
      try {
        const res = ins.run(tripId, existing + i, s.geofenceId, s.name, s.area, s.shape, now.toISOString(), userId);
        added.push(toStop(this.db.prepare("SELECT * FROM trip_stops WHERE id = ?").get(Number(res.lastInsertRowid)) as unknown as StopRow));
      } catch (err) {
        if (/UNIQUE constraint failed: trip_stops\.trip_id, trip_stops\.geofence_id/.test(String((err as Error).message))) throw new StopDuplicateError();
        throw err;
      }
    });
    return added;
  }

  addStop(tripId: number, input: StopInput, userId: number | null, now: Date): TripStop | null {
    return this.addStops(tripId, [input], userId, now)?.[0] ?? null;
  }

  /**
   * Removes a stop and renumbers the rest. False when the stop is not on this trip; `StopHasRemitosError` when a remito
   * is linked to it (the caller must unlink first, never silently).
   */
  removeStop(tripId: number, stopId: number): boolean {
    return this.tx(() => {
      if (!this.openTripRow(tripId)) return false;
      const stop = this.db.prepare("SELECT id FROM trip_stops WHERE id = ? AND trip_id = ?").get(stopId, tripId);
      if (!stop) return false;
      const linked = this.db.prepare("SELECT COUNT(*) AS n FROM remito_stops WHERE stop_id = ?").get(stopId) as { n: number };
      if (linked.n > 0) throw new StopHasRemitosError();
      this.db.prepare("DELETE FROM trip_stops WHERE id = ?").run(stopId);
      this.renumber(tripId);
      return true;
    });
  }

  private renumber(tripId: number): void {
    const upd = this.db.prepare("UPDATE trip_stops SET position = ? WHERE id = ?");
    this.stopRows(tripId).forEach((r, i) => {
      if (r.position !== i) upd.run(i, r.id);
    });
  }

  /** `order` must list every stop of the trip exactly once. Null when the trip is gone. */
  reorderStops(tripId: number, order: number[]): TripStop[] | null {
    return this.tx(() => {
      if (!this.openTripRow(tripId)) return null;
      const current = this.stopRows(tripId).map((r) => r.id);
      if (order.length !== current.length || new Set(order).size !== order.length || !order.every((id) => current.includes(id))) {
        throw new InvalidOrderError();
      }
      const upd = this.db.prepare("UPDATE trip_stops SET position = ? WHERE id = ?");
      order.forEach((id, i) => upd.run(i, id));
      return this.listStops(tripId);
    });
  }

  /** The stop a remito is linked to, or null (trip-level remito, or no such remito). */
  stopIdOfRemito(remitoId: number): number | null {
    const r = this.db.prepare("SELECT stop_id FROM remito_stops WHERE remito_id = ?").get(remitoId) as { stop_id: number } | undefined;
    return r?.stop_id ?? null;
  }

  /** Every remito to stop link of a trip. */
  remitoLinks(tripId: number): { remitoId: number; stopId: number }[] {
    const rows = this.db
      .prepare("SELECT rs.remito_id, rs.stop_id FROM remito_stops rs JOIN remitos r ON r.id = rs.remito_id WHERE r.trip_id = ? ORDER BY rs.remito_id")
      .all(tripId) as { remito_id: number; stop_id: number }[];
    return rows.map((r) => ({ remitoId: r.remito_id, stopId: r.stop_id }));
  }

  /** Links a remito to a stop of its own trip, or clears the link with `null`. False when the remito is gone. */
  setRemitoStop(remitoId: number, stopId: number | null): boolean {
    return this.tx(() => {
      const cur = this.remitoRow(remitoId);
      if (!cur) return false;
      this.openTripRow(cur.trip_id);
      this.writeLink(remitoId, cur.trip_id, stopId);
      return true;
    });
  }

  /** Inside a transaction: sets or clears a remito's link; a stop of another trip throws `InvalidStopError`. */
  private writeLink(remitoId: number, tripId: number, stopId: number | null): void {
    if (stopId === null) {
      this.db.prepare("DELETE FROM remito_stops WHERE remito_id = ?").run(remitoId);
      return;
    }
    const stop = this.db.prepare("SELECT id FROM trip_stops WHERE id = ? AND trip_id = ?").get(stopId, tripId);
    if (!stop) throw new InvalidStopError();
    this.db.prepare("INSERT INTO remito_stops(remito_id, stop_id) VALUES (?, ?) ON CONFLICT(remito_id) DO UPDATE SET stop_id = excluded.stop_id").run(remitoId, stopId);
  }

  /** Multi-unit listing, newest first; headers and counts only. Caps at `limit` (default 500) and flags `truncated`. */
  listTrips(filter: TripListFilter): { trips: TripListItem[]; truncated: boolean } {
    if (filter.deviceIds && filter.deviceIds.length === 0) return { trips: [], truncated: false };
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (filter.status === "open") where.push("t.closed_at IS NULL");
    if (filter.status === "closed") where.push("t.closed_at IS NOT NULL");
    if (filter.deviceIds) {
      where.push(`t.device_id IN (${filter.deviceIds.map(() => "?").join(", ")})`);
      args.push(...filter.deviceIds);
    }
    if (filter.from !== undefined) {
      where.push("t.started_at >= ?");
      args.push(filter.from);
    }
    if (filter.to !== undefined) {
      where.push("t.started_at < ?");
      args.push(filter.to);
    }
    const limit = Math.min(Math.max(1, Math.trunc(filter.limit ?? MAX_TRIP_LIST)), MAX_TRIP_LIST);
    const rows = this.db
      .prepare(
        `SELECT t.*, (SELECT COUNT(*) FROM remitos r WHERE r.trip_id = t.id) AS remito_count, (SELECT COUNT(*) FROM trip_stops s WHERE s.trip_id = t.id) AS stop_count
         FROM trips t ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY t.started_at DESC, t.id DESC LIMIT ?`,
      )
      .all(...args, limit + 1) as unknown as (TripRow & { remito_count: number; stop_count: number })[];
    const page = rows.slice(0, limit);
    const progress = this.listProgress(page.filter((r) => r.closed_at === null && r.stop_count > 0).map((r) => r.id));
    return {
      trips: page.map((r) => ({ ...toHeader(r), remitoCount: r.remito_count, stopCount: r.stop_count, stopProgress: progress.get(r.id) ?? null })),
      truncated: rows.length > limit,
    };
  }

  /** Saved progress merged with the CURRENT stops of the given open trips; trips without usable progress are absent. No Traccar call. */
  private listProgress(tripIds: number[]): Map<number, StopProgressSummary> {
    const out = new Map<number, StopProgressSummary>();
    const saved = new StopAlertStore(this.db).progressFor(tripIds);
    if (saved.size === 0) return out;
    const stops = this.db
      .prepare("SELECT trip_id, id, shape FROM trip_stops WHERE trip_id IN (SELECT value FROM json_each(?)) ORDER BY trip_id, position, id")
      .all(JSON.stringify([...saved.keys()])) as unknown as { trip_id: number; id: number; shape: StopShape | null }[];
    for (const [tripId, row] of saved) {
      const refs: PlannedStopRef[] = stops.filter((s) => s.trip_id === tripId).map((s) => ({ id: s.id, supported: s.shape !== null }));
      const summary = summaryView(row, refs);
      if (summary) out.set(tripId, summary);
    }
    return out;
  }

  /** Detail view of an open trip's progress; null for closed trips and trips without planned stops. Saved state only. */
  stopProgressOf(trip: Pick<Trip, "id" | "closedAt" | "stops">): StopProgressDetail | null {
    if (trip.closedAt !== null || trip.stops.length === 0) return null;
    const saved = new StopAlertStore(this.db).progressFor([trip.id]).get(trip.id);
    return detailView(saved, trip.stops.map((s) => ({ id: s.id, supported: s.shape !== null })));
  }

  /** Open trips only. `null` clears the notes. */
  patchNotes(id: number, notes: string | null, userId: number | null, now: Date): Trip | null {
    if (!this.openTripRow(id)) return null;
    const clean = text("notes", notes);
    // The guard in the WHERE keeps a concurrent close from being overwritten, whatever happened since the check above.
    const res = this.db
      .prepare("UPDATE trips SET notes = ?, updated_at = ?, updated_by = ? WHERE id = ? AND closed_at IS NULL")
      .run(clean, now.toISOString(), userId, id);
    if (res.changes === 0) throw new TripClosedError();
    return this.get(id);
  }

  /**
   * Freezes an open trip. `build` runs inside the write transaction with the trip's CURRENT lines (so lines edited while the
   * caller was reading positions are evaluated as stored) and must be synchronous and pure. Returns null if the trip is
   * gone, throws `TripClosedError` if it was closed meanwhile (e.g. by a concurrent close); nothing is written then.
   * With `expected` (the stops and links the caller evaluated) it also throws `StopsChangedError`, before `build`, when
   * the stored plan differs.
   */
  close(id: number, userId: number | null, build: (lines: RemitoLine[]) => CloseData, expected?: StopPlan): Trip | null {
    return this.tx(() => {
      if (!this.openTripRow(id)) return null;
      if (expected && !samePlan(expected, { stops: this.listStops(id), links: this.remitoLinks(id) })) throw new StopsChangedError();
      const lines = (this.db.prepare("SELECT id FROM remitos WHERE trip_id = ? ORDER BY id").all(id) as { id: number }[]).flatMap((r) => this.remitoFrom(this.remitoRow(r.id)!).lines);
      const data = build(lines);
      const res = this.db
        .prepare(
          "UPDATE trips SET closed_at = ?, closed_by = ?, verdict = ?, distance_m = ?, coverage = ?, snapshot = ?, snapshot_version = ? WHERE id = ? AND closed_at IS NULL",
        )
        .run(data.closedAt, userId, data.verdict, data.distanceM, data.coverage, snapshotJson(data.snapshot), data.snapshotVersion, id);
      if (res.changes === 0) throw new TripClosedError();
      return this.get(id);
    });
  }

  /** Discards an open trip with everything under it. Returns the file ids to drop, or null if the trip is gone. */
  remove(id: number): { fileIds: string[] } | null {
    return this.tx(() => {
      if (!this.openTripRow(id)) return null;
      const fileIds: string[] = [];
      for (const r of this.db.prepare("SELECT id FROM remitos WHERE trip_id = ?").all(id) as { id: number }[]) fileIds.push(...this.deleteRemito(r.id));
      this.db.prepare("DELETE FROM trip_stops WHERE trip_id = ?").run(id);
      this.db.prepare("DELETE FROM trips WHERE id = ?").run(id);
      return { fileIds };
    });
  }

  getRemito(id: number): Remito | null {
    const r = this.remitoRow(id);
    return r ? this.remitoFrom(r) : null;
  }

  addRemito(tripId: number, input: RemitoInput, userId: number | null, now: Date): Remito | null {
    return this.tx(() => {
      if (!this.openTripRow(tripId)) return null;
      const number = text("number", input.number, true)!;
      const customer = text("customer", input.customer, true)!;
      const destination = text("destination", input.destination);
      const notes = text("notes", input.notes);
      const lines = (input.lines ?? []).map(cleanLine);
      const res = this.db
        .prepare("INSERT INTO remitos(trip_id, number, customer, destination, notes, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(tripId, number, customer, destination, notes, now.toISOString(), userId);
      const id = Number(res.lastInsertRowid);
      this.insertLines(id, lines);
      if (input.stopId !== undefined && input.stopId !== null) this.writeLink(id, tripId, input.stopId);
      return this.getRemito(id);
    });
  }

  /** `undefined` keeps a field, `null` clears an optional one; `lines` replaces the whole set atomically. */
  updateRemito(id: number, patch: RemitoPatch, userId: number | null, now: Date): Remito | null {
    return this.tx(() => {
      const cur = this.remitoRow(id);
      if (!cur) return null;
      this.openTripRow(cur.trip_id);
      const number = patch.number === undefined ? cur.number : text("number", patch.number, true)!;
      const customer = patch.customer === undefined ? cur.customer : text("customer", patch.customer, true)!;
      const destination = patch.destination === undefined ? cur.destination : text("destination", patch.destination);
      const notes = patch.notes === undefined ? cur.notes : text("notes", patch.notes);
      const lines = patch.lines === undefined ? undefined : patch.lines.map(cleanLine);
      this.db
        .prepare("UPDATE remitos SET number = ?, customer = ?, destination = ?, notes = ?, updated_at = ?, updated_by = ? WHERE id = ?")
        .run(number, customer, destination, notes, now.toISOString(), userId, id);
      if (lines) {
        this.db.prepare("DELETE FROM remito_lines WHERE remito_id = ?").run(id);
        this.insertLines(id, lines);
      }
      if (patch.stopId !== undefined) this.writeLink(id, cur.trip_id, patch.stopId);
      return this.getRemito(id);
    });
  }

  /** Returns the file ids to drop, or null if the remito is gone. */
  removeRemito(id: number): { fileIds: string[] } | null {
    return this.tx(() => {
      const cur = this.remitoRow(id);
      if (!cur) return null;
      this.openTripRow(cur.trip_id);
      return { fileIds: this.deleteRemito(id) };
    });
  }

  /** Links an already stored file. Null when the remito is gone. */
  addFile(remitoId: number, file: Omit<RemitoFile, "uploadedAt">, userId: number | null, now: Date): RemitoFile | null {
    return this.tx(() => {
      const cur = this.remitoRow(remitoId);
      if (!cur) return null;
      this.openTripRow(cur.trip_id);
      const n = (this.db.prepare("SELECT COUNT(*) AS n FROM remito_files WHERE remito_id = ?").get(remitoId) as { n: number }).n;
      if (n >= MAX_REMITO_FILES) throw new TooManyFilesError();
      const at = now.toISOString();
      try {
        this.db
          .prepare("INSERT INTO remito_files(remito_id, file_id, name, mime, size, uploaded_at, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .run(remitoId, file.id, file.name, file.mime, file.size, at, userId);
      } catch (err) {
        if (/UNIQUE constraint failed: remito_files\.file_id/.test(String((err as Error).message))) throw new DuplicateFileError();
        throw err;
      }
      return { ...file, uploadedAt: at };
    });
  }

  /**
   * Cheap pre-flight for an upload, so a refused one never writes bytes: false when the remito is gone, throws
   * `TripClosedError` / `TooManyFilesError`. `addFile` re-checks inside its transaction (the answer can go stale).
   */
  checkAttachable(remitoId: number): boolean {
    const cur = this.remitoRow(remitoId);
    if (!cur) return false;
    this.openTripRow(cur.trip_id);
    const n = (this.db.prepare("SELECT COUNT(*) AS n FROM remito_files WHERE remito_id = ?").get(remitoId) as { n: number }).n;
    if (n >= MAX_REMITO_FILES) throw new TooManyFilesError();
    return true;
  }

  /** A file attached to this remito (closed trips included: proofs stay readable), or null. */
  getFile(remitoId: number, fileId: string): RemitoFile | null {
    const f = this.db.prepare("SELECT * FROM remito_files WHERE remito_id = ? AND file_id = ?").get(remitoId, fileId) as FileRow | undefined;
    return f ? { id: f.file_id, name: f.name ?? "", mime: f.mime ?? "", size: f.size ?? 0, uploadedAt: f.uploaded_at } : null;
  }

  /** Unlinks a file; returns its id so the caller can drop it, or null if it was not attached to this remito. */
  removeFile(remitoId: number, fileId: string): string | null {
    return this.tx(() => {
      const cur = this.remitoRow(remitoId);
      if (!cur) return null;
      this.openTripRow(cur.trip_id);
      const res = this.db.prepare("DELETE FROM remito_files WHERE remito_id = ? AND file_id = ?").run(remitoId, fileId);
      return res.changes > 0 ? fileId : null;
    });
  }
}
