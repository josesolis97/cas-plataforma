import { dayjs } from '@/lib/format'
import type { LiveError, Meter, Trip } from './service'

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
  /** Offline because the meter service is not allowed to read this unit, not because the unit is unreachable */
  noAccess: boolean
  /** The odometer source changed since the baseline: the partial is not reliable */
  mismatch: boolean
  clamped: boolean
  /** The unit has no reading at all, so there is nothing to save as a trip */
  noPosition: boolean
  canReset: boolean
}

const OFFLINE_ERRORS: ReadonlySet<LiveError> = new Set(['traccar_unavailable', 'technical_token_missing', 'technical_token_no_access'])

export function meterDisplay(meter: Meter): MeterDisplay {
  return {
    partial: meter.partialKm,
    since: `desde ${formatShort(meter.baselineAt)}`,
    offline: meter.liveError !== null && OFFLINE_ERRORS.has(meter.liveError),
    noAccess: meter.liveError === 'technical_token_no_access',
    mismatch: meter.sourceMismatch,
    clamped: meter.clamped,
    noPosition: meter.liveError === 'no_position',
    canReset: meter.canReset,
  }
}

/** Km are shown with two decimals, so every figure is rounded before it is added up */
export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100

type TripKmFields = Pick<Trip, 'km' | 'sourceMismatch' | 'clamped'>

/** Km of a trip as a number; null when the odometer source changed and there is no figure. The one source for screen and exports */
export function tripKmValue(trip: TripKmFields): number | null {
  if (trip.km === null || trip.sourceMismatch) return null
  return trip.clamped ? 0 : round2(trip.km)
}

/** Km of a saved trip as text, with the reason when there is no plain number to show */
export function tripKm(trip: TripKmFields): { text: string; hint: string | null } {
  const km = tripKmValue(trip)
  if (km === null) return { text: '—', hint: 'La fuente del odómetro cambió durante el viaje' }
  return { text: formatKm(km), hint: trip.clamped ? 'ajustado a 0' : null }
}

/** Inclusive local date range ending today, as the service expects it */
export function tripsRange(days = TRIPS_DAYS, now = dayjs()) {
  return { from: now.subtract(days - 1, 'day').format('YYYY-MM-DD'), to: now.format('YYYY-MM-DD') }
}
