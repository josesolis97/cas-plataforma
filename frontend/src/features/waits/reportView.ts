import type { Cell } from 'write-excel-file/browser'
import type { WaitEndReason, WaitReportRow } from './service'

// Pure builders of the "Tiempos de espera" report: what the table shows and what both exports carry. The view and the
// exports read the SAME rows, so they cannot disagree.

/** The service cap; the notice repeats it */
export const WAIT_REPORT_MAX_ROWS = 5000
export const WAIT_REPORT_MAX_DAYS = 92

export const TRUNCATED_NOTICE = `Resultado truncado: se muestran las ${WAIT_REPORT_MAX_ROWS} esperas más recientes. Acotá el período o los filtros.`

/** Above this many rows the PDF is slow to build in the browser, so the user is asked first */
export const PDF_CONFIRM_ROWS = 2000

export const pdfConfirmMessage = (count: number): string | null =>
  count > PDF_CONFIRM_ROWS ? `El PDF de ${count.toLocaleString('es-AR')} esperas puede tardar un rato. El Excel es más rápido. ¿Generar el PDF igual?` : null

/** Exactly the ten columns of the spec. Flags such as "aproximada" or the end reason are only shown on screen. */
export const REPORT_HEAD = [
  'Unidad',
  'Geocerca',
  'Entrada',
  'Hora de sensor',
  'Salida',
  'Espera (h:mm)',
  'Operación (h:mm)',
  'Límite (h:mm)',
  'Superada',
  'Sin operación',
]

/** Minutes as h:mm ("0:05", "1:15", "24:00") */
export function formatHm(minutes: number): string {
  const total = Math.max(0, Math.round(minutes))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

const TZ = 'America/Argentina/Buenos_Aires'
const parts = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})

/** The Buenos Aires wall clock of an instant as YYYY-MM-DDTHH:mm:ss, whatever zone this device is in */
export function baWallClock(iso: string): string {
  const p: Record<string, string> = {}
  for (const x of parts.formatToParts(new Date(iso))) p[x.type] = x.value
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`
}

/** DD/MM/YYYY HH:mm in Buenos Aires */
export function formatBaDateTime(iso: string): string {
  const w = baWallClock(iso)
  return `${w.slice(8, 10)}/${w.slice(5, 7)}/${w.slice(0, 4)} ${w.slice(11, 16)}`
}

/** Today in Buenos Aires as YYYY-MM-DD */
export const baToday = (now: Date = new Date()): string => baWallClock(now.toISOString()).slice(0, 10)

/** Adds days to a YYYY-MM-DD calendar date (no zone involved) */
function addDays(ymd: string, n: number): string {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

export function reportRangeError(from: string, to: string): string | null {
  if (!/^\d{4}-\d\d-\d\d$/.test(from) || !/^\d{4}-\d\d-\d\d$/.test(to)) return 'Elegí las fechas desde y hasta.'
  if (from > to) return 'La fecha "hasta" debe ser posterior o igual a "desde".'
  if (addDays(from, WAIT_REPORT_MAX_DAYS - 1) < to) return `El rango máximo es de ${WAIT_REPORT_MAX_DAYS} días.`
  return null
}

const END_REASONS: Record<WaitEndReason, string | null> = {
  exit: null,
  closed_by_config: 'Control desactivado',
  device_removed: 'Unidad dada de baja',
}

/** The indicator of a wait that did not end by the unit leaving; null for a normal exit or an open wait */
export const endReasonText = (reason: WaitEndReason | null): string | null => (reason ? END_REASONS[reason] : null)

const yesNo = (v: boolean) => (v ? 'Sí' : 'No')

function texts(r: WaitReportRow, blank: string): string[] {
  return [
    r.deviceName,
    r.geofenceName,
    formatBaDateTime(r.startedAt),
    r.sensorAt ? formatBaDateTime(r.sensorAt) : blank,
    r.endedAt ? formatBaDateTime(r.endedAt) : blank,
    formatHm(r.waitMinutes),
    r.operationMinutes === null ? blank : formatHm(r.operationMinutes),
    formatHm(r.thresholdMin),
    yesNo(r.exceeded),
    yesNo(r.sinOperacion),
  ]
}

/** PDF body: the ten columns, blank where they do not apply */
export const reportPdfRows = (rows: WaitReportRow[]): string[][] => rows.map((r) => texts(r, ''))

/** Excel stores the Buenos Aires wall clock, like every other export of the app (Excel has no zones) */
const xlsxBaDateTime = (iso: string): Cell => ({ value: new Date(baWallClock(iso) + 'Z'), type: Date, format: 'dd/mm/yyyy hh:mm:ss' })
const xlsxMinutes = (min: number): Cell => ({ value: min / 1440, type: Number, format: '[h]:mm' })

/** Excel body: dates and durations stay numeric so they sort and sum */
export const reportXlsxRows = (rows: WaitReportRow[]): Cell[][] =>
  rows.map((r) => [
    r.deviceName,
    r.geofenceName,
    xlsxBaDateTime(r.startedAt),
    r.sensorAt ? xlsxBaDateTime(r.sensorAt) : '',
    r.endedAt ? xlsxBaDateTime(r.endedAt) : '',
    xlsxMinutes(r.waitMinutes),
    r.operationMinutes === null ? '' : xlsxMinutes(r.operationMinutes),
    xlsxMinutes(r.thresholdMin),
    yesNo(r.exceeded),
    yesNo(r.sinOperacion),
  ])

export interface DisplayRow {
  id: number
  /** The ten values, "—" where they do not apply */
  cells: string[]
  /** Over the limit: the row is marked red */
  over: boolean
  /** Indicators shown next to the values, outside the ten columns */
  flags: string[]
}

export function reportDisplayRows(rows: WaitReportRow[]): DisplayRow[] {
  return rows.map((r) => ({
    id: r.id,
    cells: texts(r, '—'),
    over: r.exceeded,
    flags: [r.lowConfidence ? 'Aproximada' : null, endReasonText(r.endReason)].filter((f): f is string => f !== null),
  }))
}
