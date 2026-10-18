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

/**
 * Eventos sin repetidos, del más viejo al más nuevo. A igual hora, en la misma geocerca la entrada va antes
 * que la salida (así una estadía de duración cero empareja bien); el orden entre geocercas distintas no
 * afecta el emparejamiento.
 */
function normalize(events: UnitEvent[]): UnitEvent[] {
  const seen = new Set<string>()
  const unique = events.filter((e) => {
    if (!isGeofenceEvent(e)) return false
    const key = `${e.unitId}:${e.geofenceId}:${e.type}:${Date.parse(e.time)}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  const rank = (e: UnitEvent) => (e.type === 'geofenceEnter' ? 0 : 1)
  return unique.sort(
    (a, b) => Date.parse(a.time) - Date.parse(b.time) || a.geofenceId! - b.geofenceId! || rank(a) - rank(b),
  )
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
    // Una estadía recortada por el período (sin entrada o sin salida) solo tiene un mínimo: no se descarta
    if (v.enter && v.exit && v.durationMs < minStayMs) continue
    byUnit.set(v.unitId, [...(byUnit.get(v.unitId) ?? []), v])
  }

  const limit = Math.min(to.getTime(), Date.now())
  return [...byUnit].sort(([a], [b]) => a - b).map(([unitId, visits]) => unitTimeline(unitId, visits, from, limit))
}

/** Largo de la unión de intervalos [inicio, fin], recortada a [min, max] */
function unionMs(spans: { start: number; end: number }[], min: number, max: number): number {
  let total = 0
  let reach = min
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    const start = Math.max(span.start, reach)
    const end = Math.min(span.end, max)
    if (end > start) {
      total += end - start
      reach = end
    }
  }
  return total
}

function unitTimeline(unitId: number, visits: Visit[], from: Date, limit: number): UnitTimeline {
  const stays = visits
    .map((visit) => {
      const start = visit.enter ? Date.parse(visit.enter) : from.getTime()
      return { visit, start, end: start + visit.durationMs }
    })
    .sort((a, b) => a.start - b.start)

  const rows: TimelineRow[] = []
  const rowVisit = new Map<TimelineRow, Visit>()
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
      const row: TimelineRow = {
        ...base,
        time: v.enter,
        kind: 'enter',
        insideMs: v.exit ? null : v.durationMs,
        travelMs,
        beforePeriod: false,
        stillInside: !v.exit,
      }
      rows.push(row)
      rowVisit.set(row, v)
    }
    if (v.exit) {
      const row: TimelineRow = {
        ...base,
        time: v.exit,
        kind: 'exit',
        insideMs: v.durationMs,
        travelMs: null,
        beforePeriod: !v.enter,
        stillInside: false,
      }
      rows.push(row)
      rowVisit.set(row, v)
    }
    covered = Math.max(covered ?? end, end)
  }

  // Tiempo adentro de la unidad: unión de las estadías, no la suma por geocerca (que cuenta doble lo solapado)
  totals.insideMs = unionMs(stays, from.getTime(), limit)

  // A igual hora: primero las salidas de estadías que venían de antes, después las entradas y al final
  // las salidas de estadías de duración cero, para que cada una quede después de su entrada
  const zero = new Set(
    stays.filter(({ visit: v, start, end }) => v.enter && v.exit && start === end).map((s) => s.visit),
  )
  const rank = (r: TimelineRow) => (r.kind === 'enter' ? 1 : zero.has(rowVisit.get(r)!) ? 2 : 0)
  rows.sort((a, b) => Date.parse(a.time) - Date.parse(b.time) || rank(a) - rank(b) || a.geofenceId - b.geofenceId)
  return { unitId, rows, totals }
}
