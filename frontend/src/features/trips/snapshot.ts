// Reader of the frozen trip snapshot. The server computes everything at close; the client only reads what was stored.
// A trip closed before stops existed (v1), or whose snapshot has no usable stops section, is `{ legacy: true }`:
// the UI shows "Sin paradas registradas" and NEVER tries to rebuild the stops from the plan or from positions.

export type StopStatus = 'visited' | 'not_visited' | 'insufficient_data' | 'unsupported_geometry'

export interface StopTemp {
  /** Held-value segments overlapping the stay (not raw readings); 0 means no valid reading */
  segments: number
  min: number | null
  max: number | null
  /** Time-weighted average over the covered part of the stay */
  avg: number | null
  /** Minutes of the stay with no valid reading */
  gapMinutes: number
}

export interface StopVisit {
  arrival: string
  departure: string
  dwellMinutes: number
  arrivalClipped: boolean
  departureClipped: boolean
}

export interface StopSnapshot {
  stopId: number
  position: number
  geofenceId: number
  name: string
  status: StopStatus
  firstArrival: string | null
  lastDeparture: string | null
  visitCount: number
  totalDwellMinutes: number
  /** The stay was already running at the first usable position */
  arrivalClipped: boolean
  /** The stay was still running at the last usable position */
  departureClipped: boolean
  outOfSequence: boolean
  visits: StopVisit[]
  temp: StopTemp | null
  linkedRemitoIds: number[]
}

export interface StopsSection {
  minDwellMinutes: number
  mergeGapMinutes: number
  outOfSequence: number[]
  items: StopSnapshot[]
}

export type StopsView = { legacy: true } | { legacy: false; section: StopsSection }

export const LEGACY_STOPS_TEXT = 'Sin paradas registradas'

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Stops of a closed trip: v2 and later with a well-formed section is `{ legacy: false }`; everything else is legacy */
export function readStops(snapshot: unknown, version: number | null): StopsView {
  if (version === null || version < 2 || !isObject(snapshot)) return { legacy: true }
  const stops = snapshot.stops
  if (!isObject(stops) || !Array.isArray(stops.items)) return { legacy: true }
  return { legacy: false, section: stops as unknown as StopsSection }
}
