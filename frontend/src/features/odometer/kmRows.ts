import { dayjs } from '@/lib/format'
import { formatNum } from './partial'
import type { DailyReport, Trip } from './service'

// Pure numbers behind the Kilometraje report: the screen, the Excel and the PDF all read them from here

export const FLEET_MAX_DAYS = 31
export const SINGLE_MAX_DAYS = 366
export const FLEET = 'all'

/** Km are shown with two decimals, so every figure is rounded before it is added up */
export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100

export const noData = (source: string) => source === 'missing' || source === 'none'

/** The last 7 closed days: the report never includes today */
export function defaultRange(now = dayjs()) {
  return { from: now.subtract(7, 'day').format('YYYY-MM-DD'), to: now.subtract(1, 'day').format('YYYY-MM-DD') }
}

export function rangeError(target: string, from: string, to: string): string | null {
  const f = dayjs(from)
  const t = dayjs(to)
  if (!from || !to || !f.isValid() || !t.isValid()) return 'Fechas no válidas.'
  if (t.isBefore(f)) return 'La fecha "hasta" no puede ser anterior a "desde".'
  const days = t.diff(f, 'day') + 1
  if (target === FLEET && days > FLEET_MAX_DAYS) return `Para todas las unidades el rango máximo es de ${FLEET_MAX_DAYS} días.`
  if (days > SINGLE_MAX_DAYS) return `El rango máximo es de ${SINGLE_MAX_DAYS} días.`
  return null
}

export interface DayCell {
  km: number
  /** No stored reading for that day (counted as 0 in the totals) */
  noData: boolean
}

export interface DailyMatrix {
  dates: string[]
  rows: { id: number; name: string; cells: DayCell[]; total: number }[]
  colTotals: number[]
  total: number
}

export function buildMatrix(report: DailyReport): DailyMatrix {
  const dates = [...new Set(report.rows.map((r) => r.date))].sort()
  const byKey = new Map(report.rows.map((r) => [`${r.deviceId}|${r.date}`, r]))
  const rows = report.devices.map((d) => {
    const cells = dates.map((date): DayCell => {
      const r = byKey.get(`${d.id}|${date}`)
      return r ? { km: round2(r.km), noData: noData(r.source) } : { km: 0, noData: true }
    })
    return { id: d.id, name: d.name, cells, total: round2(cells.reduce((t, c) => t + c.km, 0)) }
  })
  const colTotals = dates.map((_, i) => round2(rows.reduce((t, r) => t + r.cells[i].km, 0)))
  return { dates, rows, colTotals, total: round2(rows.reduce((t, r) => t + r.total, 0)) }
}

export const formatDay = (ymd: string) => dayjs(ymd).format('DD/MM/YYYY')
const formatDayShort = (ymd: string) => dayjs(ymd).format('DD/MM')

/** Km of a trip as a number; null when the odometer source changed and there is no figure */
export function tripKmValue(trip: Trip): number | null {
  if (trip.km === null || trip.sourceMismatch) return null
  return trip.clamped ? 0 : round2(trip.km)
}

export const tripsTotal = (trips: Trip[]) => round2(trips.reduce((t, x) => t + (tripKmValue(x) ?? 0), 0))

export type GridCell = string | number | null

export interface Grid {
  head: string[]
  body: GridCell[][]
  foot: GridCell[]
}

/** Table of the "Por día" tab: a date list for one unit, a device x day matrix for the fleet */
export function dailyGrid(m: DailyMatrix, fleet: boolean): Grid {
  if (!fleet) {
    const row = m.rows[0]
    return {
      head: ['Fecha', 'Km'],
      body: m.dates.map((d, i) => [formatDay(d), row?.cells[i].noData ? null : (row?.cells[i].km ?? null)]),
      foot: ['Total', m.total],
    }
  }
  return {
    head: ['Móvil', ...m.dates.map(formatDayShort), 'Total'],
    body: m.rows.map((r) => [r.name, ...r.cells.map((c) => (c.noData ? null : c.km)), r.total]),
    foot: ['Total', ...m.colTotals, m.total],
  }
}

export const TRIP_HEAD = ['Móvil', 'Desde', 'Hasta', 'Km', 'Usuario', 'Nota']

export const tripGrid = (trips: Trip[], deviceName: (id: number) => string): GridCell[][] =>
  trips.map((t) => [
    deviceName(t.deviceId),
    t.startedAt,
    t.endedAt,
    tripKmValue(t),
    t.userName ?? '',
    t.note ?? '',
  ])

export const cellText = (v: GridCell): string => (v === null ? '—' : typeof v === 'number' ? formatNum(v) : v)
