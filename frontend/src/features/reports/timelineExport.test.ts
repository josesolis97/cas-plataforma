import { describe, expect, it } from 'vitest'
import { timelineCsvRows, timelineXlsxRows, timelineXlsxTotals } from './timelineExport'
import type { TimelineRow, UnitTimeline } from './timeline'

const MIN = 60_000
const names = { unit: (id: number) => `U${id}`, geofence: (id: number) => `G${id}` }

const row = (over: Partial<TimelineRow>): TimelineRow => ({
  unitId: 1,
  geofenceId: 10,
  time: '2026-03-02T09:00:00Z',
  kind: 'enter',
  insideMs: null,
  travelMs: null,
  beforePeriod: false,
  stillInside: false,
  ...over,
})

const unit = (unitId: number, rows: TimelineRow[], insideMs: number, travelMs: number): UnitTimeline => ({
  unitId,
  rows,
  totals: { entries: rows.filter((r) => r.kind === 'enter').length, insideMs, travelMs },
})

const units = [
  unit(
    1,
    [
      row({ kind: 'exit', insideMs: 90 * MIN, beforePeriod: true }),
      row({ kind: 'enter', travelMs: 45 * MIN, insideMs: 30 * MIN, stillInside: true }),
      row({ kind: 'exit', insideMs: 30 * MIN }),
    ],
    120 * MIN,
    45 * MIN,
  ),
  unit(2, [row({ unitId: 2, kind: 'enter', insideMs: 5 * MIN, stillInside: true })], 5 * MIN, 0),
]

describe('timelineCsvRows', () => {
  const rows = timelineCsvRows(units, names)

  it('uses the Detalle duration text instead of whole-minute numbers', () => {
    expect(rows[0][4]).toBe('≥ 1 h 30 min')
    expect(rows[2][4]).toBe('30 min')
  })

  it('marks partial durations with "≥" and leaves empty cells for missing values', () => {
    expect(rows[1][4]).toBe('≥ 30 min')
    expect(rows[1][5]).toBe('45 min')
    expect(rows[0][5]).toBe('')
  })

  it('adds a totals row after each unit', () => {
    expect(rows[3]).toEqual(['U1', 'Totales', '', '1 entrada', '2 h 0 min', '45 min', ''])
    expect(rows[5]).toEqual(['U2', 'Totales', '', '1 entrada', '5 min', '0 min', ''])
    expect(rows).toHaveLength(3 + 1 + 1 + 1)
  })
})

describe('timelineXlsxRows', () => {
  const rows = timelineXlsxRows(units, names)

  it('writes durations with the shared Excel duration cell', () => {
    expect(rows[0][4]).toMatchObject({ value: 90 / 1440, format: '[h]:mm:ss' })
    expect(rows[1][6]).toMatchObject({ value: 45 / 1440, format: '[h]:mm:ss' })
  })

  it('flags partial durations like Detalle does', () => {
    expect(rows.map((r) => r[5])).toEqual(['Sí', 'Sí', 'No', 'Sí'])
  })
})

describe('timelineXlsxTotals', () => {
  it('has one row per unit with duration cells', () => {
    const rows = timelineXlsxTotals(units, names)
    expect(rows.map((r) => [r[0], r[1]])).toEqual([
      ['U1', 1],
      ['U2', 1],
    ])
    expect(rows[0][2]).toMatchObject({ value: 120 / 1440, format: '[h]:mm:ss' })
  })
})
