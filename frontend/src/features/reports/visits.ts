import type { UnitEvent } from '@/api'

/** Estadía de una unidad dentro de una geocerca */
export interface Visit {
  unitId: number
  geofenceId: number
  /** null = ya estaba adentro al empezar el período */
  enter: string | null
  /** null = seguía adentro al terminar el período */
  exit: string | null
  /** Tiempo adentro dentro del período; si falta la entrada o la salida, es un mínimo */
  durationMs: number
}

/**
 * Empareja entradas y salidas (eventos geofenceEnter / geofenceExit, del más viejo al más nuevo).
 * Una salida sin entrada previa es una estadía que empezó antes del período; una entrada sin salida,
 * una que sigue abierta. Si llegan dos entradas seguidas, vale la primera.
 */
export function toVisits(events: UnitEvent[], from: Date, to: Date): Visit[] {
  const end = Math.min(to.getTime(), Date.now())
  const open = new Map<string, { unitId: number; geofenceId: number; enter: string }>()
  const visits: Visit[] = []

  for (const e of events) {
    if (!e.geofenceId) continue
    const key = `${e.unitId}:${e.geofenceId}`
    if (e.type === 'geofenceEnter') {
      if (!open.has(key)) open.set(key, { unitId: e.unitId, geofenceId: e.geofenceId, enter: e.time })
    } else if (e.type === 'geofenceExit') {
      const enter = open.get(key)?.enter ?? null
      open.delete(key)
      visits.push({
        unitId: e.unitId,
        geofenceId: e.geofenceId,
        enter,
        exit: e.time,
        durationMs: Math.max(0, Date.parse(e.time) - (enter ? Date.parse(enter) : from.getTime())),
      })
    }
  }
  for (const v of open.values()) {
    visits.push({ ...v, exit: null, durationMs: Math.max(0, end - Date.parse(v.enter)) })
  }

  const start = (v: Visit) => (v.enter ? Date.parse(v.enter) : from.getTime())
  return visits.sort((a, b) => start(b) - start(a))
}

export interface GeofenceTotals {
  geofenceId: number
  visits: number
  units: number
  durationMs: number
}

/** Totales por geocerca, de la más visitada a la menos */
export function totalsByGeofence(visits: Visit[]): GeofenceTotals[] {
  const map = new Map<number, { visits: number; units: Set<number>; durationMs: number }>()
  for (const v of visits) {
    const t = map.get(v.geofenceId) ?? { visits: 0, units: new Set(), durationMs: 0 }
    t.visits++
    t.units.add(v.unitId)
    t.durationMs += v.durationMs
    map.set(v.geofenceId, t)
  }
  return [...map]
    .map(([geofenceId, t]) => ({ geofenceId, visits: t.visits, units: t.units.size, durationMs: t.durationMs }))
    .sort((a, b) => b.visits - a.visits)
}
