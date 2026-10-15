import { dayjs } from '@/lib/format'
import type { Meter, Trip } from './service'

export const NOTE_MAX = 500
/** The unit panel lists the trips of the last 31 days (the service's range cap for several devices) */
export const TRIPS_DAYS = 31
export const TRIPS_SHOWN = 5

/** Same formatting as the odometer line of the unit panel */
export const formatNum = (km: number) =>
  km.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export const formatKm = (km: number) => `${formatNum(km)} km`

export const noteLength = (note: string) => note.trim().length

export const formatKmOrDash = (km: number | null) => (km === null ? '—' : formatKm(km))

/** "DD/MM HH:mm" */
export const formatShort = (iso: string) => dayjs(iso).format('DD/MM HH:mm')

export interface MeterDisplay {
  partial: number | null
  /** "desde DD/MM HH:mm" */
  since: string
  /** The equipment could not be read now: the values shown are the last known ones */
  offline: boolean
  /** The odometer source changed since the baseline: the partial is not reliable */
  mismatch: boolean
  clamped: boolean
  /** The unit has no reading at all, so there is nothing to save as a trip */
  noPosition: boolean
  canReset: boolean
}

export function meterDisplay(meter: Meter): MeterDisplay {
  return {
    partial: meter.partialKm,
    since: `desde ${formatShort(meter.baselineAt)}`,
    offline: meter.liveError === 'traccar_unavailable' || meter.liveError === 'technical_token_missing',
    mismatch: meter.sourceMismatch,
    clamped: meter.clamped,
    noPosition: meter.liveError === 'no_position',
    canReset: meter.canReset,
  }
}

/** Km of a saved trip, with the reason when there is no plain number to show */
export function tripKm(trip: Pick<Trip, 'km' | 'sourceMismatch' | 'clamped'>): { text: string; hint: string | null } {
  if (trip.km === null || trip.sourceMismatch) {
    return { text: '—', hint: 'La fuente del odómetro cambió durante el viaje' }
  }
  if (trip.clamped) return { text: formatKm(0), hint: 'ajustado a 0' }
  return { text: formatKm(trip.km), hint: null }
}

/** Inclusive local date range ending today, as the service expects it */
export function tripsRange(days = TRIPS_DAYS, now = dayjs()) {
  return { from: now.subtract(days - 1, 'day').format('YYYY-MM-DD'), to: now.format('YYYY-MM-DD') }
}
