import type { UnitEvent } from '@/api'

/** Duración mínima por defecto: 0 muestra todo, así Cronológico, Por unidad y Resumen coinciden */
export const DEFAULT_MIN_STAY_MS = 0

/** Estadía de una unidad dentro de una geocerca, medida contra el período del reporte */
export interface Stay {
  unitId: number
  geofenceId: number
  /** Entrada, ISO 8601; en una estadía que viene de antes es el inicio del período */
  start: string
  /** Salida, ISO 8601; null = sigue adentro */
  end: string | null
  /** No hubo entrada en el período: la estadía empezó antes */
  beforePeriod: boolean
  /** No hubo salida en el período: sigue adentro */
  stillInside: boolean
  /** Visita con entrada y salida en el período: es lo que informa el reporte de geocercas del servidor */
  complete: boolean
  /** Tiempo adentro dentro del período; es un mínimo si no es `complete` */
  durationMs: number
  /** Inicio y fin dentro del período, en ms */
  spanStart: number
  spanEnd: number
}

/**
 * Empareja entradas y salidas como el reporte de geocercas del servidor: por unidad y geocerca, del evento más
 * viejo al más nuevo (a igual hora, en el orden recibido); una segunda entrada pisa a la primera y una salida
 * solo cierra una entrada abierta. Además devuelve lo que el servidor descarta: una salida sin entrada es una
 * estadía que empezó antes del período (desde `from`) y una entrada sin salida sigue adentro (hasta min(to, now)).
 * Los eventos fuera del período se ignoran. Orden: entrada más vieja primero (a igual hora, por unidad y geocerca).
 */
export function toStays(events: UnitEvent[], from: Date, to: Date, now = Date.now()): Stay[] {
  const f = from.getTime()
  const t = to.getTime()
  const limit = Math.min(t, now)

  const relevant = events
    .map((e, i) => ({ e, i, time: Date.parse(e.time) }))
    .filter(({ e, time }) => e.geofenceId && (e.type === 'geofenceEnter' || e.type === 'geofenceExit') && time >= f && time <= t)
    .sort((a, b) => a.time - b.time || a.i - b.i)

  const open = new Map<string, number>()
  // Claves con algún evento ya visto: solo la primera salida huérfana de una clave es una estadía de antes
  const seen = new Set<string>()
  const out: Stay[] = []
  const push = (unitId: number, geofenceId: number, start: number, end: number | null, edge: 'before' | 'inside' | null) => {
    const spanEnd = Math.max(start, end ?? limit)
    out.push({
      unitId,
      geofenceId,
      start: new Date(start).toISOString(),
      end: end === null ? null : new Date(end).toISOString(),
      beforePeriod: edge === 'before',
      stillInside: edge === 'inside',
      complete: edge === null,
      durationMs: spanEnd - start,
      spanStart: start,
      spanEnd,
    })
  }

  for (const { e, time } of relevant) {
    const key = `${e.unitId}:${e.geofenceId}`
    const first = !seen.has(key)
    seen.add(key)
    if (e.type === 'geofenceEnter') open.set(key, time)
    else if (!open.has(key)) {
      // Una salida sin entrada que no abre la serie (tras una visita cerrada u otra huérfana) se descarta
      if (first) push(e.unitId, e.geofenceId!, f, time, 'before')
    } else if (time >= open.get(key)!) {
      push(e.unitId, e.geofenceId!, open.get(key)!, time, null)
      open.delete(key)
    }
  }
  for (const [key, start] of open) {
    const [unitId, geofenceId] = key.split(':').map(Number)
    push(unitId, geofenceId, start, null, 'inside')
  }

  return out.sort(
    (a, b) => a.spanStart - b.spanStart || a.unitId - b.unitId || a.geofenceId - b.geofenceId,
  )
}

/** Descarta las visitas completas más cortas que `minStayMs`; las que tocan un borde del período nunca se descartan */
export const applyMinStay = (stays: Stay[], minStayMs: number): Stay[] =>
  stays.filter((s) => !s.complete || s.durationMs >= minStayMs)

export interface GeofenceTotals {
  geofenceId: number
  visits: number
  units: number
  durationMs: number
  /** El total incluye estadías que tocan un borde del período: es un mínimo */
  partial: boolean
}

/** Totales por geocerca, de la más visitada a la menos */
export function totalsByGeofence(stays: Stay[]): GeofenceTotals[] {
  const map = new Map<number, { visits: number; units: Set<number>; durationMs: number; partial: boolean }>()
  for (const s of stays) {
    const t = map.get(s.geofenceId) ?? { visits: 0, units: new Set(), durationMs: 0, partial: false }
    t.visits++
    t.units.add(s.unitId)
    t.durationMs += s.durationMs
    t.partial ||= !s.complete
    map.set(s.geofenceId, t)
  }
  return [...map]
    .map(([geofenceId, t]) => ({ geofenceId, visits: t.visits, units: t.units.size, durationMs: t.durationMs, partial: t.partial }))
    .sort((a, b) => b.visits - a.visits)
}

/** Tiempo adentro de todas las unidades: suma de la unión por unidad, así una geocerca dentro de otra no cuenta doble */
export function insideMs(stays: Stay[], from: Date, to: Date, now = Date.now()): number {
  return toUnitStays(stays, from, to, { minStayMs: 0, now }).reduce((t, u) => t + u.totals.insideMs, 0)
}

/** Estadía en la vista por unidad, con el tiempo entre geocercas que la precede */
export interface UnitStay extends Stay {
  /**
   * Tiempo desde que la unidad salió de TODAS las geocercas hasta esta entrada. No es tiempo de manejo: incluye
   * paradas fuera de geocercas. Se calcula una sola vez sobre la línea de tiempo completa de la unidad (con las
   * estadías de borde y las cortas), así que no cambia con los filtros de pantalla. null = no hay estadía previa,
   * la entrada cae adentro de otra geocerca o la estadía viene de antes del período; no es lo mismo que 0.
   */
  gapMs: number | null
}

export interface UnitStaysTotals {
  entries: number
  insideMs: number
  /** Suma de los `gapMs` de las estadías mostradas; null si ninguna tiene */
  gapMs: number | null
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
 * Estadías por unidad con el tiempo entre geocercas y totales. El hueco de cada estadía se calcula sobre todas las
 * estadías de la unidad y mide el tiempo fuera de TODAS las geocercas (unión de intervalos), así una geocerca grande
 * no corta un viaje. Recién después se filtra lo que se muestra (`minStayMs`, `onlyComplete`): las estadías que tocan
 * un borde del período nunca se descartan por duración, y los totales salen solo de las filas mostradas.
 */
export function toUnitStays(
  stays: Stay[],
  from: Date,
  to: Date,
  {
    minStayMs = DEFAULT_MIN_STAY_MS,
    onlyComplete = false,
    now = Date.now(),
  }: { minStayMs?: number; onlyComplete?: boolean; now?: number } = {},
): UnitStays[] {
  const byUnit = new Map<number, Stay[]>()
  for (const s of stays) byUnit.set(s.unitId, [...(byUnit.get(s.unitId) ?? []), s])

  const limit = Math.min(to.getTime(), now)
  const out: UnitStays[] = []
  for (const [unitId, list] of [...byUnit].sort(([a], [b]) => a - b)) {
    const ordered = [...list].sort((a, b) => a.spanStart - b.spanStart || a.geofenceId - b.geofenceId)
    // Hasta cuándo hubo alguna geocerca cubriendo a la unidad, contando todas las estadías
    let covered: number | null = null
    const timeline = ordered.map((s): UnitStay => {
      // Entrar a una geocerca estando adentro de otra no es tiempo entre geocercas
      const gapMs = s.beforePeriod || covered === null || s.spanStart < covered ? null : s.spanStart - covered
      covered = Math.max(covered ?? s.spanEnd, s.spanEnd)
      return { ...s, gapMs }
    })

    const shown = applyMinStay(onlyComplete ? timeline.filter((s) => s.complete) : timeline, minStayMs) as UnitStay[]
    if (shown.length === 0) continue
    const gaps = shown.flatMap((s) => (s.gapMs === null ? [] : [s.gapMs]))
    out.push({
      unitId,
      stays: shown,
      totals: {
        entries: shown.filter((s) => !s.beforePeriod).length,
        // Tiempo adentro de la unidad: unión de las estadías, no la suma por geocerca (que cuenta doble lo solapado)
        insideMs: unionMs(shown, from.getTime(), limit),
        gapMs: gaps.length ? gaps.reduce((t, g) => t + g, 0) : null,
      },
    })
  }
  return out
}
