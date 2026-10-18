import type { Cell } from 'write-excel-file/browser'
import { formatDateTime, formatDuration } from '@/lib/format'
import { xlsxDateTime, xlsxDuration } from './excel'
import type { TimelineRow, UnitTimeline } from './timeline'

export interface TimelineNames {
  unit: (id: number) => string
  geofence: (id: number) => string
}

/** La duración es un mínimo si falta la entrada o la salida */
const isPartial = (r: TimelineRow) => r.beforePeriod || r.stillInside

/** Texto de duración; con "≥" cuando es un mínimo */
export const insideText = (r: TimelineRow) =>
  r.insideMs === null ? '—' : `${isPartial(r) ? '≥ ' : ''}${formatDuration(r.insideMs)}`

export const eventText = (r: TimelineRow) => (r.kind === 'enter' ? 'Entrada' : 'Salida')

export const note = (r: TimelineRow) => (r.beforePeriod ? 'Antes del período' : r.stillInside ? 'Sigue adentro' : '')

export const CSV_HEADER = ['Unidad', 'Fecha/hora', 'Geocerca', 'Evento', 'Tiempo adentro', 'Traslado', 'Nota']

/** Filas del CSV: las de cada unidad seguidas de su fila de totales */
export function timelineCsvRows(units: UnitTimeline[], names: TimelineNames): string[][] {
  return units.flatMap((u) => [
    ...u.rows.map((r) => [
      names.unit(r.unitId),
      formatDateTime(r.time),
      names.geofence(r.geofenceId),
      eventText(r),
      r.insideMs === null ? '' : insideText(r),
      r.travelMs === null ? '' : formatDuration(r.travelMs),
      note(r),
    ]),
    [
      names.unit(u.unitId),
      'Totales',
      '',
      `${u.totals.entries} ${u.totals.entries === 1 ? 'entrada' : 'entradas'}`,
      formatDuration(u.totals.insideMs),
      formatDuration(u.totals.travelMs),
      '',
    ],
  ])
}

/** Filas de la hoja Cronológico; la duración parcial va en su propia columna, como en el detalle */
export function timelineXlsxRows(units: UnitTimeline[], names: TimelineNames): Cell[][] {
  return units.flatMap((u) =>
    u.rows.map((r) => [
      names.unit(r.unitId),
      xlsxDateTime(r.time),
      names.geofence(r.geofenceId),
      eventText(r),
      r.insideMs === null ? '' : xlsxDuration(r.insideMs),
      isPartial(r) ? 'Sí' : 'No',
      r.travelMs === null ? '' : xlsxDuration(r.travelMs),
      note(r),
    ]),
  )
}

/** Filas de la hoja de totales por unidad */
export function timelineXlsxTotals(units: UnitTimeline[], names: TimelineNames): Cell[][] {
  return units.map((u) => [
    names.unit(u.unitId),
    u.totals.entries,
    xlsxDuration(u.totals.insideMs),
    xlsxDuration(u.totals.travelMs),
  ])
}
