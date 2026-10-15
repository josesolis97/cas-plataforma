import { xlsxDate, xlsxDateTime, xlsxKm, type XlsxSheet } from '@/features/reports/excel'
import { dayjs } from '@/lib/format'
import { formatNum, round2, tripKmValue } from './partial'
import type { DailyReport, Trip } from './service'

// Pure numbers behind the Kilometraje report: the screen, the Excel and the PDF all read them from here

export { round2, tripKmValue }

export const FLEET_MAX_DAYS = 31
export const SINGLE_MAX_DAYS = 366
export const FLEET = 'all'

export const isNoData = (source: string) => source === 'missing' || source === 'none'

const DAY_MS = 86_400_000
/** Calendar days between two YYYY-MM-DD dates, both included. Parsed as UTC so DST never shifts it */
const daysBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / DAY_MS + 1
const addDay = (ymd: string, n: number) => new Date(Date.parse(ymd) + n * DAY_MS).toISOString().slice(0, 10)

/** The last 7 closed days: the report never includes today */
export function defaultRange(now = dayjs()) {
  return { from: now.subtract(7, 'day').format('YYYY-MM-DD'), to: now.subtract(1, 'day').format('YYYY-MM-DD') }
}

const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && dayjs(s).isValid()

export function rangeError(target: string, from: string, to: string): string | null {
  if (!isDate(from) || !isDate(to)) return 'Fechas no válidas.'
  const days = daysBetween(from, to)
  if (days < 1) return 'La fecha "hasta" no puede ser anterior a "desde".'
  if (target === FLEET && days > FLEET_MAX_DAYS) return `Para todas las unidades el rango máximo es de ${FLEET_MAX_DAYS} días.`
  if (days > SINGLE_MAX_DAYS) return `El rango máximo es de ${SINGLE_MAX_DAYS} días.`
  return null
}

export interface DayCell {
  km: number
  /** No stored reading for that day (counted as 0 in the totals) */
  noData: boolean
}

export interface Period {
  from: string
  to: string
}

export interface DailyMatrix {
  dates: string[]
  rows: { id: number; name: string; cells: DayCell[]; total: number }[]
  colTotals: number[]
  total: number
  /** What the report really covers: the requested range cut at the last closed day. null when no day is covered */
  effective: Period | null
  /** The requested range ended after the last closed day */
  cut: boolean
}

export function buildMatrix(report: DailyReport, range: Period): DailyMatrix {
  const last = report.lastClosedDate
  const end = last && last < range.to ? last : range.to
  const effective = last && end >= range.from ? { from: range.from, to: end } : null
  const dates = effective
    ? Array.from({ length: daysBetween(effective.from, effective.to) }, (_, i) => addDay(effective.from, i))
    : []
  const byKey = new Map(report.rows.map((r) => [`${r.deviceId}|${r.date}`, r]))
  const rows = report.devices.map((d) => {
    const cells = dates.map((date): DayCell => {
      const r = byKey.get(`${d.id}|${date}`)
      return r ? { km: round2(r.km), noData: isNoData(r.source) } : { km: 0, noData: true }
    })
    return { id: d.id, name: d.name, cells, total: round2(cells.reduce((t, c) => t + c.km, 0)) }
  })
  const colTotals = dates.map((_, i) => round2(rows.reduce((t, r) => t + r.cells[i].km, 0)))
  return {
    dates,
    rows,
    colTotals,
    total: round2(rows.reduce((t, r) => t + r.total, 0)),
    effective,
    cut: !!last && last < range.to,
  }
}

export const formatDay = (ymd: string) => dayjs(ymd).format('DD/MM/YYYY')
const formatDayShort = (ymd: string) => dayjs(ymd).format('DD/MM')

/** "del 08/10/2026 al 14/10/2026", the period the screen, the Excel and the PDF show */
export const periodText = (m: DailyMatrix) =>
  m.effective ? `del ${formatDay(m.effective.from)} al ${formatDay(m.effective.to)}` : 'sin días cerrados'

/** Summary of the bar chart for screen readers */
export function barsSummary(m: DailyMatrix): string {
  const cells = m.rows[0]?.cells ?? []
  const best = cells.reduce((b, c, i) => (c.km > (cells[b]?.km ?? -1) ? i : b), 0)
  const peak = cells.length ? `, máximo ${formatNum(cells[best].km)} km el ${formatDay(m.dates[best])}` : ''
  return `Km por día, ${periodText(m)}: ${m.dates.length} días, total ${formatNum(m.total)} km${peak}`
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
  trips.map((t) => [deviceName(t.deviceId), t.startedAt, t.endedAt, tripKmValue(t), t.userName ?? '', t.note ?? ''])

export const cellText = (v: GridCell): string => (v === null ? '—' : typeof v === 'number' ? formatNum(v) : v)

/** The two Excel sheets, with the same numbers as the screen. Cells without a figure stay empty so SUM works */
export function kmSheets(m: DailyMatrix, trips: Trip[], fleet: boolean, deviceName: (id: number) => string): XlsxSheet[] {
  const grid = dailyGrid(m, fleet)
  const num = (v: GridCell) => (typeof v === 'number' ? xlsxKm(v) : null)
  return [
    {
      name: 'Por día',
      columns: grid.head.map((header, i) => ({ header, width: i === 0 ? (fleet ? 24 : 14) : fleet ? 10 : 12 })),
      rows: [
        ...grid.body.map((r, ri) =>
          r.map((v, i) => (i > 0 ? num(v) : fleet ? v : xlsxDate(m.dates[ri]))),
        ),
        grid.foot.map((v, i) => (i === 0 ? v : num(v))),
      ],
    },
    {
      name: 'Viajes',
      columns: TRIP_HEAD.map((header, i) => ({ header, width: [24, 20, 20, 12, 18, 40][i] })),
      rows: tripGrid(trips, deviceName).map((r) => [
        r[0],
        xlsxDateTime(r[1] as string),
        xlsxDateTime(r[2] as string),
        num(r[3]),
        r[4],
        r[5],
      ]),
    },
  ]
}
