import { dayjs } from '@/lib/format'
import type { StopProgressEntry, Trip, TripListItem } from './service'

// Text and refetch rules for the live stop progress of OPEN trips. The numbers and states come from the server.

/** The worker evaluates every alert cycle; a minute keeps the screen close to it without hammering the service */
export const PROGRESS_REFETCH_MS = 60_000

const hm = (iso: string) => dayjs(iso).format('HH:mm')
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** Open trips with planned stops can change under the user's eyes (including "not evaluated yet"); closed ones never do */
export const listRefetchInterval = (data: { trips: readonly TripListItem[] } | undefined): number | false =>
  data?.trips.some((t) => t.closedAt === null && t.stopCount > 0) ? PROGRESS_REFETCH_MS : false

export const detailRefetchInterval = (data: { trip: Pick<Trip, 'closedAt' | 'stops'> } | undefined): number | false =>
  data && data.trip.closedAt === null && data.trip.stops.length > 0 ? PROGRESS_REFETCH_MS : false

/** Stops text of a trip row; unavailable progress is not an error, the planned count is still shown */
export function rowStopsText(trip: Pick<TripListItem, 'closedAt' | 'stopCount' | 'stopProgress'>): string {
  const planned = plural(trip.stopCount, 'parada', 'paradas')
  if (trip.closedAt !== null || trip.stopCount === 0) return planned
  const p = trip.stopProgress
  return p ? `${p.completed} de ${p.total} paradas terminadas` : `${planned} · progreso no disponible`
}

export function stopStateText(e: Pick<StopProgressEntry, 'status' | 'arrivalAt' | 'arrivalClipped' | 'departureAt'>): string {
  const from = e.arrivalClipped ? 'antes del inicio' : e.arrivalAt ? hm(e.arrivalAt) : null
  if (e.status === 'pending') return 'Pendiente'
  if (e.status === 'inside') return from ? `En la parada (desde ${from})` : 'En la parada'
  return from && e.departureAt ? `Terminada (${from} - ${hm(e.departureAt)})` : 'Terminada'
}

/** A later visit: shown for the record, it never implies an email */
export const visitText = (v: { arrivalAt: string; departureAt: string | null }): string =>
  v.departureAt ? `${hm(v.arrivalAt)} - ${hm(v.departureAt)}` : `desde ${hm(v.arrivalAt)}`
