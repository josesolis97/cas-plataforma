import { describe, expect, it } from 'vitest'
import { dayjs, formatDateTime } from '@/lib/format'
import type { Stay, UnitStays } from './intervals'
import {
  STAYS_CSV_HEADER,
  UNIT_STAYS_CSV_HEADER,
  geofenceTotalsCsvRows,
  geofenceTotalsXlsxRows,
  staysCsvRows,
  staysXlsxRows,
  stayNames,
  unitStaysCsvRows,
  unitStaysXlsxRows,
  unitStaysXlsxTotals,
} from './intervalsExport'

const MIN = 60_000
const names = { unit: (id: number) => `U${id}`, geofence: (id: number) => `G${id}` }
const START = '2026-03-02T09:00:00.000Z'
const END = '2026-03-02T10:30:00.000Z'

const stay = (over: Partial<Stay>): Stay => ({
  unitId: 1,
  geofenceId: 10,
  start: START,
  end: END,
  beforePeriod: false,
  stillInside: false,
  durationMs: 90 * MIN,
  complete: true,
  spanStart: 0,
  spanEnd: 0,
  ...over,
})

const list = [
  stay({}),
  stay({ geofenceId: 20, beforePeriod: true, complete: false, durationMs: 30 * MIN }),
  stay({ geofenceId: 30, end: null, stillInside: true, complete: false, durationMs: 45 * MIN }),
]

describe('staysCsvRows', () => {
  const rows = staysCsvRows(list, names)

  it('has the on-screen columns', () => {
    expect(STAYS_CSV_HEADER).toEqual(['Unidad', 'Geocerca', 'Entrada', 'Salida', 'Duración'])
    expect(rows.every((r) => r.length === STAYS_CSV_HEADER.length)).toBe(true)
  })

  it('writes dates and duration like the screen', () => {
    expect(rows[0]).toEqual(['U1', 'G10', formatDateTime(START), formatDateTime(END), '1 h 30 min'])
  })

  it('marks the period edges with text and "≥"', () => {
    expect(rows[1][2]).toBe('Antes del período')
    expect(rows[1][4]).toBe('≥ 30 min')
    expect(rows[2][3]).toBe('Sigue adentro')
    expect(rows[2][4]).toBe('≥ 45 min')
  })
})

describe('staysXlsxRows', () => {
  const rows = staysXlsxRows(list, names)

  it('writes real date cells and the shared duration cell', () => {
    expect(rows[0][2]).toMatchObject({ type: Date, format: 'dd/mm/yyyy hh:mm:ss' })
    expect(rows[0][3]).toMatchObject({ type: Date })
    expect(rows[0][4]).toMatchObject({ value: 90 / 1440, format: '[h]:mm:ss' })
  })

  it('keeps the local wall-clock time of the screen in the date cell', () => {
    const cell = rows[0][2] as { value: Date }
    expect(dayjs(cell.value.toISOString().replace('Z', '')).format('DD/MM/YYYY HH:mm:ss')).toBe(formatDateTime(START))
  })

  it('writes text on the edges and flags partial durations', () => {
    expect(rows[1][2]).toBe('Antes del período')
    expect(rows[2][3]).toBe('Sigue adentro')
    expect(rows.map((r) => r[5])).toEqual(['No', 'Sí', 'Sí'])
  })
})

describe('geofence totals', () => {
  const totals = [
    { geofenceId: 10, visits: 3, units: 2, durationMs: 100 * MIN, partial: false },
    { geofenceId: 20, visits: 1, units: 1, durationMs: 30 * MIN, partial: true },
  ]

  it('writes csv rows with the on-screen columns', () => {
    expect(geofenceTotalsCsvRows(totals, names)).toEqual([
      ['G10', '3', '2', '1 h 40 min'],
      ['G20', '1', '1', '≥ 30 min'],
    ])
  })

  it('writes xlsx rows with a duration cell', () => {
    const [row, partial] = geofenceTotalsXlsxRows(totals, names)
    expect(row.slice(0, 3)).toEqual(['G10', 3, 2])
    expect(row[3]).toMatchObject({ value: 100 / 1440, format: '[h]:mm:ss' })
    expect([row[4], partial[4]]).toEqual(['No', 'Sí'])
  })
})

describe('per unit view', () => {
  const units: UnitStays[] = [
    {
      unitId: 1,
      stays: [
        { ...stay({}), gapMs: null },
        { ...stay({ geofenceId: 20, end: null, stillInside: true, complete: false, durationMs: 30 * MIN }), gapMs: 45 * MIN },
      ],
      totals: { entries: 2, insideMs: 120 * MIN, gapMs: 45 * MIN },
    },
    { unitId: 2, stays: [{ ...stay({ unitId: 2 }), gapMs: null }], totals: { entries: 1, insideMs: 90 * MIN, gapMs: null } },
  ]

  it('csv: adds the Entre geocercas column and keeps every row a stay, with no totals rows', () => {
    const rows = unitStaysCsvRows(units, names)
    expect(UNIT_STAYS_CSV_HEADER).toEqual(['Unidad', 'Geocerca', 'Entrada', 'Salida', 'Duración', 'Entre geocercas'])
    expect(rows[0][5]).toBe('')
    expect(rows[1][5]).toBe('45 min')
    expect(rows).toHaveLength(3)
    expect(rows.map((r) => r[0])).toEqual(['U1', 'U1', 'U2'])
  })

  it('xlsx: writes the gap and partial flag as cells', () => {
    const rows = unitStaysXlsxRows(units, names)
    expect(rows).toHaveLength(3)
    expect(rows[0][5]).toBe('')
    expect(rows[1][5]).toMatchObject({ value: 45 / 1440, format: '[h]:mm:ss' })
    expect(rows.map((r) => r[6])).toEqual(['No', 'Sí', 'No'])
  })

  it('xlsx: one totals row per unit', () => {
    const rows = unitStaysXlsxTotals(units, names)
    expect(rows.map((r) => [r[0], r[1]])).toEqual([
      ['U1', 2],
      ['U2', 1],
    ])
    expect(rows[0][2]).toMatchObject({ value: 120 / 1440, format: '[h]:mm:ss' })
    // sin hueco previo no hay tiempo entre geocercas: celda vacía, no cero
    expect(rows[1][3]).toBe('')
    expect(rows[0][3]).toMatchObject({ value: 45 / 1440 })
  })
})

describe('stayNames', () => {
  const resolve = stayNames(new Map([[1, 'Camión 1']]), new Map([[5, 'Depósito']]))

  it('uses the catalog names', () => {
    expect(resolve.unit(1)).toBe('Camión 1')
    expect(resolve.geofence(5)).toBe('Depósito')
  })

  it('falls back to the id when the unit or geofence is not in the catalog', () => {
    expect(resolve.unit(99)).toBe('Unidad 99')
    expect(resolve.geofence(77)).toBe('Geocerca eliminada (77)')
  })
})
