import type { Cell } from 'write-excel-file/browser'
import { formatDateTime, formatDuration } from '@/lib/format'
import { xlsxDateTime, xlsxDuration } from './excel'
import type { GeofenceTotals, Stay, UnitStays } from './intervals'

export interface StayNames {
  unit: (id: number) => string
  geofence: (id: number) => string
}

/** Nombres para mostrar; el reporte de eventos solo trae ids, así que lo que no está en el catálogo cae a un texto genérico */
export const stayNames = (units: Map<number, string>, geofences: Map<number, string>): StayNames => ({
  unit: (id) => units.get(id) ?? `Unidad ${id}`,
  geofence: (id) => geofences.get(id) ?? `Geocerca eliminada (${id})`,
})

export const BEFORE_PERIOD = 'Antes del período'
export const STILL_INSIDE = 'Sigue adentro'

/** Entrada en pantalla: la fecha, o "Antes del período" si la estadía toca el inicio */
export const entryText = (s: Stay) => (s.beforePeriod ? BEFORE_PERIOD : formatDateTime(s.start))

/** Salida en pantalla: la fecha, o "Sigue adentro" si falta o toca el fin del período */
export const exitText = (s: Stay) => (s.stillInside || !s.end ? STILL_INSIDE : formatDateTime(s.end))

/** Duración en pantalla; con "≥" cuando es un mínimo */
export const durationText = (s: Stay) => `${s.complete ? '' : '≥ '}${formatDuration(s.durationMs)}`

const entryCell = (s: Stay): Cell => (s.beforePeriod ? BEFORE_PERIOD : xlsxDateTime(s.start))
const exitCell = (s: Stay): Cell => (s.stillInside || !s.end ? STILL_INSIDE : xlsxDateTime(s.end))

// Cronológico

export const STAYS_CSV_HEADER = ['Unidad', 'Geocerca', 'Entrada', 'Salida', 'Duración']

export const staysCsvRows = (stays: Stay[], names: StayNames): string[][] =>
  stays.map((s) => [names.unit(s.unitId), names.geofence(s.geofenceId), entryText(s), exitText(s), durationText(s)])

/** La duración parcial va en su propia columna para poder filtrarla */
export const staysXlsxRows = (stays: Stay[], names: StayNames): Cell[][] =>
  stays.map((s) => [
    names.unit(s.unitId),
    names.geofence(s.geofenceId),
    entryCell(s),
    exitCell(s),
    xlsxDuration(s.durationMs),
    s.complete ? 'No' : 'Sí',
  ])

// Resumen

export const GEOFENCE_TOTALS_CSV_HEADER = ['Geocerca', 'Visitas', 'Unidades', 'Tiempo adentro']

export const geofenceTotalsCsvRows = (totals: GeofenceTotals[], names: StayNames): string[][] =>
  totals.map((t) => [names.geofence(t.geofenceId), String(t.visits), String(t.units), `${t.partial ? '≥ ' : ''}${formatDuration(t.durationMs)}`])

export const geofenceTotalsXlsxRows = (totals: GeofenceTotals[], names: StayNames): Cell[][] =>
  totals.map((t) => [names.geofence(t.geofenceId), t.visits, t.units, xlsxDuration(t.durationMs), t.partial ? 'Sí' : 'No'])

// Por unidad

export const UNIT_STAYS_CSV_HEADER = ['Unidad', 'Geocerca', 'Entrada', 'Salida', 'Duración', 'Entre geocercas']

/** Filas del CSV: solo estadías, para poder filtrar; los totales por unidad van en el Excel */
export const unitStaysCsvRows = (units: UnitStays[], names: StayNames): string[][] =>
  units.flatMap((u) =>
    u.stays.map((s) => [
      names.unit(s.unitId),
      names.geofence(s.geofenceId),
      entryText(s),
      exitText(s),
      durationText(s),
      s.gapMs === null ? '' : formatDuration(s.gapMs),
    ]),
  )

export const unitStaysXlsxRows = (units: UnitStays[], names: StayNames): Cell[][] =>
  units.flatMap((u) =>
    u.stays.map((s) => [
      names.unit(s.unitId),
      names.geofence(s.geofenceId),
      entryCell(s),
      exitCell(s),
      xlsxDuration(s.durationMs),
      s.gapMs === null ? '' : xlsxDuration(s.gapMs),
      s.complete ? 'No' : 'Sí',
    ]),
  )

export const unitStaysXlsxTotals = (units: UnitStays[], names: StayNames): Cell[][] =>
  units.map((u) => [names.unit(u.unitId), u.totals.entries, xlsxDuration(u.totals.insideMs), u.totals.gapMs === null ? '' : xlsxDuration(u.totals.gapMs)])
