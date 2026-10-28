import type { Position, Unit } from '@/api'
import { validTemperature } from '@/api/traccar/teltonika'
import { numericReading, readGaugeConfig } from './gaugeConfig'

// Temperature of a unit's positions, shared by the Recorrido report and the Historial page.

export const EMPTY_TEMP = 'Sin lectura'

/**
 * Temperature of one position in °C: the unit's configured source (scale and offset included) or
 * temp1 when none is set. Unlike the live gauge, a gauge hidden from the panel does not hide the data.
 * Out-of-range readings are discarded, never shown as error codes.
 * A configured source that yields nothing valid does NOT fall back to temp1: temp1 may be a different
 * sensor, and mixing sensors in one column would be worse than an empty cell.
 */
export function routeTemperature(unit: Pick<Unit, 'attributes'>, position: Position): number | null {
  const c = readGaugeConfig(unit.attributes, 'temp')
  const celsius = c.source ? numericReading(position, c.source, c) : position.temp1
  return validTemperature(celsius !== null && Number.isFinite(celsius) ? celsius : null)
}

/**
 * Whether the report should show temperature at all: the unit has a temp source configured and
 * visible in its gauges, or at least one position of the route has a valid reading. A hidden gauge
 * with no readings means the unit has no sensor to speak of.
 */
export function hasTemperatureSensor(unit: Pick<Unit, 'attributes'>, positions: Position[]): boolean {
  const c = readGaugeConfig(unit.attributes, 'temp')
  if (c.source && !c.hidden) return true
  return positions.some((p) => routeTemperature(unit, p) !== null)
}

export interface TempSummary {
  min: number
  max: number
  avg: number
  /** Positions with a valid reading */
  readings: number
  /** All positions of the route */
  positions: number
}

/** null when no position has a valid reading */
export function summarizeTemperature(rows: { temp: number | null }[]): TempSummary | null {
  const temps = rows.flatMap((r) => (r.temp === null ? [] : [r.temp]))
  if (temps.length === 0) return null
  let min = temps[0]
  let max = temps[0]
  let sum = 0
  for (const t of temps) {
    if (t < min) min = t
    if (t > max) max = t
    sum += t
  }
  return { min, max, avg: sum / temps.length, readings: temps.length, positions: rows.length }
}

export const tempText = (c: number | null) =>
  c === null ? EMPTY_TEMP : c.toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })

/** "4,2 °C", or "Sin lectura" when the position has no valid reading */
export const temperatureLabel = (c: number | null) => (c === null ? EMPTY_TEMP : `${tempText(c)} °C`)

export interface TempProfile {
  /** SVG path; the line breaks where there is no reading */
  path: string
  min: number
  max: number
}

const PAD = 4

/** Line of the readings scaled to their own min/max in a W x H box; null when there are none */
export function temperatureProfile(values: (number | null)[], width: number, height: number): TempProfile | null {
  const valid = values.filter((v): v is number => v !== null)
  if (valid.length === 0) return null
  // reduce, not Math.min(...valid): spreading a long week of positions exceeds the argument limit
  const min = valid.reduce((a, b) => (b < a ? b : a))
  const max = valid.reduce((a, b) => (b > a ? b : a))
  const n = Math.max(1, values.length - 1)
  const y = (v: number) => (max === min ? height / 2 : height - PAD - ((v - min) / (max - min)) * (height - 2 * PAD))
  const segments: string[][] = []
  let open: string[] | null = null
  values.forEach((v, i) => {
    if (v === null) {
      open = null
      return
    }
    const pt = `${((i / n) * width).toFixed(1)},${y(v).toFixed(1)}`
    if (!open) segments.push((open = []))
    open.push(pt)
  })
  const path = segments.map((s) => `M${s.length === 1 ? `${s[0]}L${s[0]}` : s.join('L')}`).join('')
  return { path, min, max }
}
