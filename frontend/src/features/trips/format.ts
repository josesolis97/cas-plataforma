import { dayjs } from '@/lib/format'
import type { StopTemp } from './snapshot'

// Text of the stop figures stored in a closed trip.

const num = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 1 })

export function dwellText(minutes: number): string {
  if (minutes < 1) return 'menos de 1 min'
  const total = Math.round(minutes)
  const h = Math.floor(total / 60)
  const m = total % 60
  if (h === 0) return `${m} min`
  return m === 0 ? `${h} h` : `${h} h ${m} min`
}

const when = (iso: string) => dayjs(iso).format('DD/MM/YYYY HH:mm')

/** A clipped arrival means the unit was already inside when the trip began: the instant is not a real arrival */
export const arrivalText = (iso: string | null, clipped: boolean): string => (clipped ? 'desde antes del inicio del viaje' : iso ? when(iso) : '—')

/** A clipped departure means the unit was still inside when the data ended */
export const departureText = (iso: string | null, clipped: boolean): string => (clipped ? 'hasta después del fin del viaje' : iso ? when(iso) : '—')

/** The average is weighted by the time each value was held, and `segments` counts held values, not raw readings */
export function stopTempText(t: StopTemp | null): string {
  if (!t || t.segments === 0 || t.avg === null || t.min === null || t.max === null) return 'Sin datos'
  const parts = [
    `${num(t.avg)} °C promedio ponderado por tiempo`,
    `mín ${num(t.min)} °C`,
    `máx ${num(t.max)} °C`,
    `${t.segments} ${t.segments === 1 ? 'tramo' : 'tramos'}`,
  ]
  if (t.gapMinutes > 0) parts.push(`${num(t.gapMinutes)} min sin lectura`)
  return parts.join(' · ')
}
