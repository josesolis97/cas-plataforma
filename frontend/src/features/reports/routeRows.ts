import type { Cell } from 'write-excel-file/browser'
import type { Position, Unit } from '@/api'
import {
  EMPTY_TEMP,
  hasTemperatureSensor,
  routeTemperature,
  summarizeTemperature,
  tempText,
  type TempSummary,
} from '@/features/unit/temperature'
import { dayjs, eventLabel, formatCoords, formatDateTime } from '@/lib/format'
import { xlsxDateTime, type XlsxSheet } from './excel'
import { rangeProblem } from './period'

// The temperature helpers live in features/unit/temperature (History uses them too)
export { EMPTY_TEMP, hasTemperatureSensor, routeTemperature, summarizeTemperature, tempText }
export type { TempSummary }

// Pure builders of the Recorrido report (route with temperature): rows, temperature summary,
// range validation and the data of the Excel and PDF exports.

/** The route report returns every position, so the range is kept short */
export const ROUTE_MAX_DAYS = 7

const NO_VALUE = '—'

export function routeRangeError(unitId: string, from: string, to: string): string | null {
  if (!unitId) return 'Elegí una unidad.'
  return rangeProblem(from, to, ROUTE_MAX_DAYS)
}

export interface RouteRow {
  id: number
  time: string
  speedKmh: number
  temp: number | null
  ignition: boolean | null
  lat: number
  lng: number
  /** Address Traccar resolved, if any */
  address: string | null
  /** What the report shows: the address when known, else "lat, lon" (geocoding may replace it) */
  location: string
  /** Alarm label, empty when the position carries none */
  event: string
}

const alarmText = (p: Position) =>
  typeof p.attributes.alarm === 'string' && p.attributes.alarm ? eventLabel('alarm', p.attributes) : ''

export function buildRouteRows(unit: Pick<Unit, 'attributes'>, positions: Position[]): RouteRow[] {
  return positions
    .map((p) => ({
      id: p.id,
      time: p.time,
      speedKmh: p.speedKmh,
      temp: routeTemperature(unit, p),
      ignition: p.ignition,
      lat: p.lat,
      lng: p.lng,
      address: p.address || null,
      location: p.address || formatCoords(p.lat, p.lng),
      event: alarmText(p),
    }))
    .sort((a, b) => Date.parse(a.time) - Date.parse(b.time))
}

export const speedText = (kmh: number) => String(Math.round(kmh))

export const ignitionText = (v: boolean | null) => (v === null ? NO_VALUE : v ? 'Sí' : 'No')

// Exports

/** Above this many rows the PDF would freeze the tab while it renders, so it carries only the first ones */
export const PDF_MAX_ROWS = 20_000

export const pdfLimitNote = (total: number) =>
  `PDF limitado a ${PDF_MAX_ROWS.toLocaleString('es-AR')} de ${total.toLocaleString('es-AR')} posiciones; el Excel incluye todas`

/** Rows for the PDF and the note to print when some were left out (null when nothing was) */
export function capForPdf(rows: RouteRow[]): { rows: RouteRow[]; total: number; note: string | null } {
  if (rows.length <= PDF_MAX_ROWS) return { rows, total: rows.length, note: null }
  return { rows: rows.slice(0, PDF_MAX_ROWS), total: rows.length, note: pdfLimitNote(rows.length) }
}

export const ROUTE_HEAD = ['Fecha/hora', 'Velocidad (km/h)', 'Temperatura (°C)', 'Encendido', 'Dirección', 'Evento']
/** The Excel also carries the coordinates apart from the address, so they are never lost */
const XLSX_HEAD = [...ROUTE_HEAD.slice(0, 5), 'Latitud', 'Longitud', ROUTE_HEAD[5]]
const XLSX_WIDTHS = [20, 16, 16, 11, 50, 12, 12, 28]
/** Index of the Temperatura column in ROUTE_HEAD */
const TEMP_COL = 2

/** Keeps the temperature entry of a row-shaped array only when the unit has a sensor */
const withTempColumn = <T>(cols: T[], withTemp: boolean): T[] => (withTemp ? cols : cols.filter((_, i) => i !== TEMP_COL))

export const routeHead = (withTemp: boolean) => withTempColumn(ROUTE_HEAD, withTemp)

/** Everything the exports print about the report, besides the rows */
export interface RouteMeta {
  unitName: string
  /** datetime-local values */
  from: string
  to: string
  summary: TempSummary | null
  positions: number
  /** Show the temperature column, summary and export columns */
  hasTemp: boolean
}

const dateTime = (v: string) => dayjs(v).format('DD/MM/YYYY HH:mm')

/** Header of the PDF: unit, range and temperature summary */
export function routeSummaryLines(meta: RouteMeta): string[] {
  const s = meta.summary
  return [
    `Unidad: ${meta.unitName}`,
    `Período: ${dateTime(meta.from)} a ${dateTime(meta.to)}`,
    `Posiciones: ${meta.positions.toLocaleString('es-AR')}`,
    ...(meta.hasTemp
      ? [
          s
            ? `Temperatura: mín ${tempText(s.min)} · máx ${tempText(s.max)} · prom ${tempText(s.avg)} °C (${s.readings.toLocaleString('es-AR')} lecturas)`
            : 'Sin lecturas de temperatura en el período',
        ]
      : []),
  ]
}

export const routePdfRows = (rows: RouteRow[], withTemp: boolean): string[][] =>
  rows.map((r) =>
    withTempColumn(
      [formatDateTime(r.time), speedText(r.speedKmh), tempText(r.temp), ignitionText(r.ignition), r.location, r.event],
      withTemp,
    ),
  )

const tempCell = (c: number | null): Cell => (c === null ? '' : { value: c, type: Number, format: '0.0' })

/** Temperature stays a number (or an empty cell) so it can be filtered and charted in Excel */
export const routeXlsxRows = (rows: RouteRow[], withTemp: boolean): Cell[][] =>
  rows.map((r) =>
    withTempColumn<Cell>(
      [
        xlsxDateTime(r.time),
        { value: Math.round(r.speedKmh), type: Number, format: '0' },
        tempCell(r.temp),
        ignitionText(r.ignition),
        r.location,
        { value: r.lat, type: Number, format: '0.000000' },
        { value: r.lng, type: Number, format: '0.000000' },
        r.event,
      ],
      withTemp,
    ),
  )

export function routeSheets(meta: RouteMeta, rows: RouteRow[]): XlsxSheet[] {
  const s = meta.summary
  const stat = (label: string, v: number | undefined): Cell[] => [label, v === undefined ? EMPTY_TEMP : tempCell(v)]
  return [
    {
      name: 'Recorrido',
      columns: withTempColumn(XLSX_HEAD.map((header, i) => ({ header, width: XLSX_WIDTHS[i] })), meta.hasTemp),
      rows: routeXlsxRows(rows, meta.hasTemp),
    },
    {
      name: 'Resumen',
      columns: [
        { header: 'Dato', width: 22 },
        { header: 'Valor', width: 24 },
      ],
      rows: [
        ['Unidad', meta.unitName],
        ['Desde', dateTime(meta.from)],
        ['Hasta', dateTime(meta.to)],
        ['Posiciones', { value: meta.positions, type: Number }],
        ...(meta.hasTemp
          ? [
              ['Lecturas de temperatura', { value: s?.readings ?? 0, type: Number }] as Cell[],
              stat('Temp. mínima (°C)', s?.min),
              stat('Temp. máxima (°C)', s?.max),
              stat('Temp. promedio (°C)', s?.avg),
            ]
          : []),
      ],
    },
  ]
}
