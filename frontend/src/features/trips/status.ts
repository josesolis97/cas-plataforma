import type { Tone } from '@/features/documents/status'
import type { TripVerdict } from './service'
import type { StopStatus } from './snapshot'

// Presentation of verdicts and stop statuses. The server decides them at close; the client only maps them to wording.

export type { StopStatus, Tone }

export interface Meta {
  label: string
  tone: Tone
}

export const TRIP_VERDICT_META: Record<TripVerdict, Meta> = {
  compliant: { label: 'Cumple', tone: 'ok' },
  deviation: { label: 'Desvío de temperatura', tone: 'critical' },
  no_data: { label: 'Sin datos de temperatura', tone: 'neutral' },
  insufficient_coverage: { label: 'Cobertura insuficiente', tone: 'warn' },
  not_applicable: { label: 'Sin control de temperatura', tone: 'neutral' },
}

/** A trip without verdict has not been closed yet */
export const tripVerdictMeta = (verdict: TripVerdict | null): Meta => (verdict ? TRIP_VERDICT_META[verdict] : { label: 'En curso', tone: 'neutral' })

/**
 * "No visitada" is a positive finding (the unit had enough data and never stayed there). Missing data and shapes that
 * cannot be evaluated are NOT that, so they get their own neutral labels.
 */
export const STOP_STATUS_META: Record<StopStatus, Meta> = {
  visited: { label: 'Visitada', tone: 'ok' },
  not_visited: { label: 'No visitada', tone: 'warn' },
  insufficient_data: { label: 'Datos insuficientes', tone: 'neutral' },
  unsupported_geometry: { label: 'Geometría no soportada', tone: 'neutral' },
}

/** Accepts any string: a newer server may send a status this client does not know, which must never read as "No visitada" */
export const stopStatusMeta = (status: string): Meta => STOP_STATUS_META[status as StopStatus] ?? { label: 'Estado desconocido', tone: 'neutral' }

export const OUT_OF_SEQUENCE_LABEL = 'Fuera de secuencia'
