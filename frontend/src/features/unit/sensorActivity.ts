import type { Position } from '@/api'
import { positionSensors, readSensorConfig, viewSensor, type SensorConfig, type SensorView } from './sensorConfig'

// Actividad de las entradas, salidas y demás sensores de encendido/apagado a lo largo de un
// recorrido, con los nombres y textos configurados en la unidad. Los sensores ocultos no cuentan.

/** Sensores de encendido/apagado visibles de cada posición */
function switchViews(positions: Position[], attributes: Record<string, unknown>) {
  const configs = new Map<string, SensorConfig>()
  const config = (key: string) => {
    let c = configs.get(key)
    if (!c) configs.set(key, (c = readSensorConfig(attributes, key)))
    return c
  }
  return positions.map((p) =>
    positionSensors(p, attributes).flatMap((s) => {
      if (typeof s.value !== 'boolean') return []
      const c = config(s.key)
      return c.hidden ? [] : [viewSensor(s, c)]
    }),
  )
}

/** Cambio de estado de un sensor en un punto del recorrido */
export interface SensorChange {
  /** Índice de la posición en el recorrido */
  index: number
  time: string
  view: SensorView
}

/** Cambios de estado, del más viejo al más nuevo (el estado inicial de cada sensor no cuenta como cambio) */
export function sensorChanges(positions: Position[], attributes: Record<string, unknown>): SensorChange[] {
  const last = new Map<string, boolean>()
  const changes: SensorChange[] = []
  switchViews(positions, attributes).forEach((views, index) => {
    for (const view of views) {
      const prev = last.get(view.sensor.key)
      if (prev !== undefined && prev !== view.active) changes.push({ index, time: positions[index].time, view })
      last.set(view.sensor.key, view.active!)
    }
  })
  return changes
}

/** Período en el que un sensor estuvo activo */
export interface Activation {
  key: string
  label: string
  /** Texto del estado activo ("Abierta", "Activo"…) */
  state: string
  /** null = ya estaba activo al empezar el período */
  start: string | null
  /** null = seguía activo al terminar el período */
  end: string | null
  /** Tiempo activo dentro del período; si falta el inicio o el fin, es un mínimo */
  durationMs: number
}

/**
 * Activaciones de cada sensor, de la más nueva a la más vieja. Si ya estaba activo en la primera
 * posición o seguía activo en la última, la duración se cuenta solo con los datos que hay: es un mínimo.
 */
export function toActivations(positions: Position[], attributes: Record<string, unknown>): Activation[] {
  const open = new Map<string, Omit<Activation, 'end' | 'durationMs'> & { since: string }>()
  const seen = new Set<string>()
  const result: Activation[] = []
  const close = ({ since, ...a }: Omit<Activation, 'end' | 'durationMs'> & { since: string }, until: string, ended: boolean) =>
    result.push({ ...a, end: ended ? until : null, durationMs: Math.max(0, Date.parse(until) - Date.parse(since)) })

  switchViews(positions, attributes).forEach((views, index) => {
    const time = positions[index].time
    for (const v of views) {
      const key = v.sensor.key
      const first = !seen.has(key)
      seen.add(key)
      const current = open.get(key)
      if (v.active && !current) {
        open.set(key, { key, label: v.label, state: v.text, start: first ? null : time, since: time })
      } else if (!v.active && current) {
        open.delete(key)
        close(current, time, true)
      }
    }
  })
  const last = positions.at(-1)
  if (last) for (const a of open.values()) close(a, last.time, false)

  return result.sort((a, b) => Date.parse(b.start ?? b.end ?? '') - Date.parse(a.start ?? a.end ?? ''))
}

export interface SensorTotals {
  label: string
  state: string
  activations: number
  /** Unidades distintas en las que se activó */
  units: number
  durationMs: number
}

/**
 * Totales por sensor, ordenados por nombre. Se agrupan por nombre y estado (no por entrada):
 * "Puerta de carga" suma en todas las unidades aunque en cada una esté en otra entrada.
 */
export function totalsBySensor(activations: (Activation & { unitId: number })[]): SensorTotals[] {
  const map = new Map<string, Omit<SensorTotals, 'units'> & { units: Set<number> }>()
  for (const a of activations) {
    const id = `${a.label}\u0000${a.state}`
    const t = map.get(id) ?? { label: a.label, state: a.state, activations: 0, units: new Set(), durationMs: 0 }
    t.activations++
    t.units.add(a.unitId)
    t.durationMs += a.durationMs
    map.set(id, t)
  }
  return [...map.values()]
    .map((t) => ({ ...t, units: t.units.size }))
    .sort((a, b) => a.label.localeCompare(b.label, 'es', { numeric: true }) || a.state.localeCompare(b.state, 'es'))
}
