import type { UnitEvent } from '@/api'
import { toVisits, type Visit } from './visits'

/** Estadías más cortas que esto se consideran pasadas y se ocultan por defecto */
export const DEFAULT_MIN_STAY_MS = 2 * 60_000

/** Fila del cronológico: una entrada o una salida de una geocerca */
export interface TimelineRow {
  unitId: number
  geofenceId: number
  time: string
  kind: 'enter' | 'exit'
  /** En salidas y en entradas abiertas: tiempo adentro; es un mínimo si `beforePeriod` o `stillInside` */
  insideMs: number | null
  /** En entradas: tiempo afuera de toda geocerca desde que se salió de la última; null si no aplica */
  travelMs: number | null
  /** Salida sin entrada: la estadía empezó antes del período */
  beforePeriod: boolean
  /** Entrada sin salida: sigue adentro al terminar el período */
  stillInside: boolean
}

export interface TimelineTotals {
  entries: number
  insideMs: number
  travelMs: number
}

export interface UnitTimeline {
  unitId: number
  rows: TimelineRow[]
  totals: TimelineTotals
}

const isGeofenceEvent = (e: UnitEvent) => !!e.geofenceId && (e.type === 'geofenceEnter' || e.type === 'geofenceExit')

/** Eventos sin repetidos, del más viejo al más nuevo y con las salidas antes que las entradas a igual hora */
function normalize(events: UnitEvent[]): UnitEvent[] {
  const seen = new Set<string>()
  const unique = events.filter((e) => {
    if (!isGeofenceEvent(e)) return false
    const key = `${e.unitId}:${e.geofenceId}:${e.type}:${Date.parse(e.time)}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  const rank = (e: UnitEvent) => (e.type === 'geofenceExit' ? 0 : 1)
  return unique.sort((a, b) => Date.parse(a.time) - Date.parse(b.time) || rank(a) - rank(b))
}

/**
 * Cronológico por unidad a partir de las mismas estadías que usa el detalle (`toVisits`).
 * El traslado se calcula sobre las estadías que quedan después de filtrar las cortas, y mide el tiempo
 * fuera de TODAS las geocercas (unión de intervalos), así una geocerca grande no corta un viaje.
 */
export function toTimeline(
  events: UnitEvent[],
  from: Date,
  to: Date,
  { minStayMs = DEFAULT_MIN_STAY_MS }: { minStayMs?: number } = {},
): UnitTimeline[] {
  const byUnit = new Map<number, Visit[]>()
  for (const v of toVisits(normalize(events), from, to)) {
    if (v.durationMs < minStayMs) continue
    byUnit.set(v.unitId, [...(byUnit.get(v.unitId) ?? []), v])
  }

  return [...byUnit].sort(([a], [b]) => a - b).map(([unitId, visits]) => unitTimeline(unitId, visits, from))
}

function unitTimeline(unitId: number, visits: Visit[], from: Date): UnitTimeline {
  const stays = visits
    .map((visit) => {
      const start = visit.enter ? Date.parse(visit.enter) : from.getTime()
      return { visit, start, end: start + visit.durationMs }
    })
    .sort((a, b) => a.start - b.start)

  const rows: TimelineRow[] = []
  const totals: TimelineTotals = { entries: 0, insideMs: 0, travelMs: 0 }
  // Hasta cuándo hubo alguna geocerca cubriendo a la unidad
  let covered: number | null = null

  for (const { visit: v, start, end } of stays) {
    const base = { unitId, geofenceId: v.geofenceId }
    if (v.enter) {
      // Entrar a una geocerca estando adentro de otra no es un traslado
      const travelMs = covered === null || start < covered ? null : start - covered
      totals.entries++
      totals.travelMs += travelMs ?? 0
      rows.push({
        ...base,
        time: v.enter,
        kind: 'enter',
        insideMs: v.exit ? null : v.durationMs,
        travelMs,
        beforePeriod: false,
        stillInside: !v.exit,
      })
    }
    if (v.exit) {
      rows.push({
        ...base,
        time: v.exit,
        kind: 'exit',
        insideMs: v.durationMs,
        travelMs: null,
        beforePeriod: !v.enter,
        stillInside: false,
      })
    }
    totals.insideMs += v.durationMs
    covered = Math.max(covered ?? end, end)
  }

  const rank = (r: TimelineRow) => (r.kind === 'exit' ? 0 : 1)
  rows.sort((a, b) => Date.parse(a.time) - Date.parse(b.time) || rank(a) - rank(b))
  return { unitId, rows, totals }
}
