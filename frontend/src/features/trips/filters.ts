import { dayjs } from '@/lib/format'
import type { TripsQuery } from './service'

// Filter of the trips list. Dates are the local days typed in the page; the query sends instants.

export const MAX_RANGE_DAYS = 31

export interface ListFilter {
  status: 'open' | 'closed'
  /** Local day, YYYY-MM-DD (closed only) */
  from: string
  to: string
  /** null: every unit the user can see */
  deviceId: number | null
}

const DAY = 'YYYY-MM-DD'

export function defaultFilter(now: Date): ListFilter {
  const day = dayjs(now)
  return { status: 'open', from: day.subtract(6, 'day').format(DAY), to: day.format(DAY), deviceId: null }
}

/** Message for a closed range the server would refuse, null when it is fine (open trips take no dates) */
export function validateFilter(f: ListFilter): string | null {
  if (f.status === 'open') return null
  if (!f.from || !f.to) return 'Indicá desde y hasta para ver viajes cerrados.'
  const days = dayjs(f.to).diff(dayjs(f.from), 'day') + 1
  if (days < 1) return 'La fecha final no puede ser anterior a la inicial.'
  if (days > MAX_RANGE_DAYS) return `El rango no puede superar ${MAX_RANGE_DAYS} días.`
  return null
}

/** Query of a VALID filter: `to` is exclusive, so it is the start of the day after the last one picked */
export function toQuery(f: ListFilter): TripsQuery {
  const devices = f.deviceId === null ? {} : { deviceIds: [f.deviceId] }
  if (f.status === 'open') return { status: 'open', ...devices }
  return {
    status: 'closed',
    from: dayjs(f.from).startOf('day').toDate().toISOString(),
    to: dayjs(f.to).add(1, 'day').startOf('day').toDate().toISOString(),
    ...devices,
  }
}
