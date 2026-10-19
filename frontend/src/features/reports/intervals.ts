import type { GeofenceInterval } from '@/api'

/** Estadías más cortas que esto se consideran pasadas y se ocultan por defecto en "Por unidad" */
export const DEFAULT_MIN_STAY_MS = 2 * 60_000

/** Estadía de una unidad dentro de una geocerca, medida contra el período del reporte */
export interface Stay {
  unitId: number
  geofenceId: number
  /** Entrada informada por el servidor, ISO 8601 */
  start: string
  /** Salida informada por el servidor, ISO 8601; null = sigue adentro */
  end: string | null
  /** La entrada toca el inicio del período (start <= from): lo de antes no se ve */
  beforePeriod: boolean
  /** La salida falta o toca el fin del período (end >= to): lo de después no se ve */
  stillInside: boolean
  /** Tiempo adentro dentro del período; es un mínimo si `partial` */
  durationMs: number
  /** La duración es un mínimo: la estadía toca un borde del período */
  partial: boolean
  /** Inicio y fin dentro del período, en ms */
  spanStart: number
  spanEnd: number
}

/**
 * Estadías del período, de la entrada más vieja a la más nueva (a igual hora, por unidad y geocerca).
 * Una estadía solo se marca "antes del período" si empieza en `from` o antes, y "sigue adentro" si le
 * falta la salida o esta llega a `to`; el tiempo se recorta al período (y a `now` si el período es futuro).
 */
export function toStays(intervals: GeofenceInterval[], from: Date, to: Date, now = Date.now()): Stay[] {
  const f = from.getTime()
  const t = to.getTime()
  const limit = Math.min(t, now)

  return intervals
    .map((i): Stay => {
      const start = i.start.getTime()
      const end = i.end?.getTime() ?? null
      const beforePeriod = start <= f
      const stillInside = end === null || end >= t
      const spanStart = Math.max(start, f)
      const spanEnd = end === null ? limit : Math.min(end, t)
      return {
        unitId: i.unitId,
        geofenceId: i.geofenceId,
        start: i.start.toISOString(),
        end: i.end ? i.end.toISOString() : null,
        beforePeriod,
        stillInside,
        durationMs: Math.max(0, spanEnd - spanStart),
        partial: beforePeriod || stillInside,
        spanStart,
        spanEnd: Math.max(spanStart, spanEnd),
      }
    })
    .sort(
      (a, b) =>
        Date.parse(a.start) - Date.parse(b.start) || a.unitId - b.unitId || a.geofenceId - b.geofenceId,
    )
}

export interface GeofenceTotals {
  geofenceId: number
  visits: number
  units: number
  durationMs: number
}

/** Totales por geocerca, de la más visitada a la menos */
export function totalsByGeofence(stays: Stay[]): GeofenceTotals[] {
  const map = new Map<number, { visits: number; units: Set<number>; durationMs: number }>()
  for (const s of stays) {
    const t = map.get(s.geofenceId) ?? { visits: 0, units: new Set(), durationMs: 0 }
    t.visits++
    t.units.add(s.unitId)
    t.durationMs += s.durationMs
    map.set(s.geofenceId, t)
  }
  return [...map]
    .map(([geofenceId, t]) => ({ geofenceId, visits: t.visits, units: t.units.size, durationMs: t.durationMs }))
    .sort((a, b) => b.visits - a.visits)
}

/** Estadía en la vista por unidad, con el traslado desde que se salió de la última geocerca */
export interface UnitStay extends Stay {
  /** Tiempo afuera de toda geocerca antes de esta entrada; null si no aplica (primera, solapada o de antes del período) */
  travelMs: number | null
}

export interface UnitStaysTotals {
  entries: number
  insideMs: number
  travelMs: number
}

export interface UnitStays {
  unitId: number
  stays: UnitStay[]
  totals: UnitStaysTotals
}

/** Largo de la unión de intervalos [inicio, fin], recortada a [min, max] */
function unionMs(spans: { spanStart: number; spanEnd: number }[], min: number, max: number): number {
  let total = 0
  let reach = min
  for (const span of [...spans].sort((a, b) => a.spanStart - b.spanStart)) {
    const start = Math.max(span.spanStart, reach)
    const end = Math.min(span.spanEnd, max)
    if (end > start) {
      total += end - start
      reach = end
    }
  }
  return total
}

/**
 * Estadías por unidad con traslado y totales. El traslado se calcula sobre las estadías que quedan después de
 * filtrar las cortas, y mide el tiempo fuera de TODAS las geocercas (unión de intervalos), así una geocerca grande
 * no corta un viaje. Las estadías que tocan un borde del período nunca se descartan: solo tienen un mínimo.
 */
export function toUnitStays(
  stays: Stay[],
  from: Date,
  to: Date,
  { minStayMs = DEFAULT_MIN_STAY_MS, now = Date.now() }: { minStayMs?: number; now?: number } = {},
): UnitStays[] {
  const byUnit = new Map<number, Stay[]>()
  for (const s of stays) {
    if (!s.partial && s.durationMs < minStayMs) continue
    byUnit.set(s.unitId, [...(byUnit.get(s.unitId) ?? []), s])
  }

  const limit = Math.min(to.getTime(), now)
  return [...byUnit]
    .sort(([a], [b]) => a - b)
    .map(([unitId, list]) => {
      const ordered = [...list].sort((a, b) => a.spanStart - b.spanStart || a.geofenceId - b.geofenceId)
      const totals: UnitStaysTotals = { entries: 0, insideMs: 0, travelMs: 0 }
      // Hasta cuándo hubo alguna geocerca cubriendo a la unidad
      let covered: number | null = null
      const rows = ordered.map((s): UnitStay => {
        let travelMs: number | null = null
        if (!s.beforePeriod) {
          // Entrar a una geocerca estando adentro de otra no es un traslado
          travelMs = covered === null || s.spanStart < covered ? null : s.spanStart - covered
          totals.entries++
          totals.travelMs += travelMs ?? 0
        }
        covered = Math.max(covered ?? s.spanEnd, s.spanEnd)
        return { ...s, travelMs }
      })
      // Tiempo adentro de la unidad: unión de las estadías, no la suma por geocerca (que cuenta doble lo solapado)
      totals.insideMs = unionMs(ordered, from.getTime(), limit)
      return { unitId, stays: rows, totals }
    })
}
