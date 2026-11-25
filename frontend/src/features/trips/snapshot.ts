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

/** `partial` is set only when malformed items were dropped from an otherwise usable v2 section */
export type StopsView = { legacy: true } | { legacy: false; section: StopsSection; partial?: true }

export const LEGACY_STOPS_TEXT = 'Sin paradas registradas'
export const PARTIAL_STOPS_TEXT = 'Algunas paradas no se pudieron mostrar'

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** Shape guard for one stored item: the fields the UI dereferences must be present and typed (unknown status strings are fine) */
function isStopItem(v: unknown): v is StopSnapshot {
  if (!isObject(v)) return false
  return (
    isNum(v.stopId) && isNum(v.position) && typeof v.name === 'string' && typeof v.status === 'string' &&
    Array.isArray(v.visits) && Array.isArray(v.linkedRemitoIds) && (v.temp === null || isObject(v.temp))
  )
}

/**
 * Stops of a closed trip. v2+ with a section that has an items array is `{ legacy: false }`; everything else is legacy.
 * Malformed items inside a usable section are DROPPED and the view carries `partial: true` (the rest stays visible;
 * the section is never rebuilt from the plan or from positions).
 */
export function readStops(snapshot: unknown, version: number | null): StopsView {
  if (version === null || version < 2 || !isObject(snapshot)) return { legacy: true }
  const stops = snapshot.stops
  if (!isObject(stops) || !Array.isArray(stops.items)) return { legacy: true }
  const items = stops.items.filter(isStopItem)
  const section = { ...(stops as unknown as StopsSection), items }
  return items.length === stops.items.length ? { legacy: false, section } : { legacy: false, section, partial: true }
}
