import { dayjs } from '@/lib/format'
import { xlsxDate } from '@/features/reports/excel'
import { describe, expect, it } from 'vitest'
import {
  barsSummary,
  buildMatrix,
  cellText,
  dailyGrid,
  defaultRange,
  isNoData,
  kmSheets,
  periodText,
  rangeError,
  round2,
  tripGrid,
  tripKmValue,
  tripsTotal,
} from './kmRows'
import { formatNum, meterDisplay, tripKm } from './partial'
import type { DailyReport, DailyRow, Meter, Trip } from './service'

const row = (deviceId: number, date: string, km: number, source = 'summary'): DailyRow => ({ deviceId, date, km, source })
const RANGE = { from: '2026-10-07', to: '2026-10-09' }
const DEVICES = [
  { id: 1, name: 'Truck 1' },
  { id: 2, name: 'Truck 2' },
]
const REPORT: DailyReport = {
  devices: DEVICES,
  lastClosedDate: '2026-10-09',
  rows: [
    row(1, '2026-10-07', 0.1),
    row(1, '2026-10-08', 0.2),
    row(1, '2026-10-09', 10.005),
    row(2, '2026-10-07', 5.5),
    row(2, '2026-10-08', 0, 'missing'),
    row(2, '2026-10-09', 0, 'none'),
  ],
}

const trip = (over: Partial<Trip> = {}): Trip => ({
  id: 1,
  deviceId: 1,
  startedAt: '2026-10-07T10:00:00.000Z',
  endedAt: '2026-10-08T10:00:00.000Z',
  km: 12.345,
  source: 'device',
  sourceMismatch: false,
  clamped: false,
  userName: 'Ana',
  note: 'ida',
  canEdit: true,
  ...over,
})

describe('round2', () => {
  it('rounds to two decimals and tames float sums', () => {
    expect(round2(0.1 + 0.2)).toBe(0.3)
    expect(round2(1.005)).toBe(1.01)
    expect(round2(2.675)).toBe(2.68)
    expect(round2(0)).toBe(0)
  })
})

describe('buildMatrix', () => {
  it('adds rounded cells so rows, columns and the grand total agree', () => {
    const m = buildMatrix(REPORT, RANGE)
    expect(m.dates).toEqual(['2026-10-07', '2026-10-08', '2026-10-09'])
    expect(m.rows[0].cells.map((c) => c.km)).toEqual([0.1, 0.2, 10.01])
    expect(m.rows[0].total).toBe(10.31)
    expect(m.rows[1].total).toBe(5.5)
    expect(m.colTotals).toEqual([5.6, 0.2, 10.01])
    expect(m.total).toBe(15.81)
    expect(round2(m.colTotals.reduce((a, b) => a + b, 0))).toBe(m.total)
  })

  it('counts missing and none days as 0 and flags them as no data', () => {
    const m = buildMatrix(REPORT, RANGE)
    expect(m.rows[1].cells.map((c) => c.noData)).toEqual([false, true, true])
    expect(m.rows[1].cells[1].km).toBe(0)
    expect(isNoData('missing')).toBe(true)
    expect(isNoData('none')).toBe(true)
    expect(isNoData('summary')).toBe(false)
  })

  it('keeps a device without rows as an all-no-data line', () => {
    const m = buildMatrix({ ...REPORT, rows: REPORT.rows.filter((r) => r.deviceId === 1) }, RANGE)
    expect(m.rows[1].cells.every((c) => c.noData && c.km === 0)).toBe(true)
    expect(m.rows[1].total).toBe(0)
  })

  it('handles empty rows and no closed day yet', () => {
    const m = buildMatrix({ devices: DEVICES, rows: [], lastClosedDate: null }, RANGE)
    expect(m.dates).toEqual([])
    expect(m.effective).toBeNull()
    expect(m.total).toBe(0)
  })

  it('takes the dates from the requested range cut at the last closed day, not from the rows', () => {
    const m = buildMatrix({ devices: DEVICES, rows: [], lastClosedDate: '2026-10-08' }, RANGE)
    expect(m.dates).toEqual(['2026-10-07', '2026-10-08'])
    expect(m.effective).toEqual({ from: '2026-10-07', to: '2026-10-08' })
    expect(m.cut).toBe(true)
    expect(m.rows[0].cells.every((c) => c.noData)).toBe(true)
  })

  it('is not cut when the range ends on a closed day, and is empty when it starts after it', () => {
    expect(buildMatrix(REPORT, RANGE).cut).toBe(false)
    const m = buildMatrix({ ...REPORT, lastClosedDate: '2026-10-06' }, RANGE)
    expect(m.dates).toEqual([])
    expect(m.effective).toBeNull()
  })

  it('describes the effective period', () => {
    expect(periodText(buildMatrix(REPORT, RANGE))).toBe('del 07/10/2026 al 09/10/2026')
    expect(periodText(buildMatrix({ ...REPORT, lastClosedDate: null }, RANGE))).toBe('sin días cerrados')
  })
})

describe('rangeError', () => {
  it('allows exactly 31 days for the fleet and refuses 32', () => {
    expect(rangeError('all', '2026-03-01', '2026-03-31')).toBeNull()
    expect(rangeError('all', '2026-03-01', '2026-04-01')).toMatch(/31/)
  })
  it('allows exactly 366 days for one unit and refuses 367', () => {
    expect(rangeError('5', '2025-01-01', '2026-01-01')).toBeNull()
    expect(rangeError('5', '2025-01-01', '2026-01-02')).toMatch(/366/)
  })
  it('refuses to before from and empty or invalid dates', () => {
    expect(rangeError('5', '2026-03-02', '2026-03-01')).toMatch(/anterior/)
    expect(rangeError('5', '', '2026-03-01')).toMatch(/no válidas/)
    expect(rangeError('5', '2026-03-01', '')).toMatch(/no válidas/)
    expect(rangeError('5', 'abc', '2026-03-01')).toMatch(/no válidas/)
  })
  it('accepts a single day', () => {
    expect(rangeError('all', '2026-03-01', '2026-03-01')).toBeNull()
  })
})

describe('defaultRange', () => {
  it('is the last 7 closed days, ending yesterday', () => {
    expect(defaultRange(dayjs('2026-10-15'))).toEqual({ from: '2026-10-08', to: '2026-10-14' })
  })
  it('crosses month and year boundaries', () => {
    expect(defaultRange(dayjs('2026-03-03'))).toEqual({ from: '2026-02-24', to: '2026-03-02' })
    expect(defaultRange(dayjs('2026-01-03'))).toEqual({ from: '2025-12-27', to: '2026-01-02' })
  })
})

describe('trip km', () => {
  it('has no number for a null km or a changed source', () => {
    expect(tripKmValue(trip({ km: null }))).toBeNull()
    expect(tripKmValue(trip({ sourceMismatch: true }))).toBeNull()
  })
  it('clamps to 0 and rounds', () => {
    expect(tripKmValue(trip({ clamped: true, km: 3 }))).toBe(0)
    expect(tripKmValue(trip())).toBe(12.35)
  })
  it('the displayed text derives from the same number', () => {
    for (const t of [trip(), trip({ km: null }), trip({ sourceMismatch: true }), trip({ clamped: true, km: 3 })]) {
      const v = tripKmValue(t)
      expect(tripKm(t).text).toBe(v === null ? '—' : `${formatNum(v)} km`)
    }
  })
  it('totals only trips that have a number', () => {
    expect(tripsTotal([trip(), trip({ km: null }), trip({ km: 0.1 }), trip({ km: 0.2 })])).toBe(12.65)
  })
})

describe('one set of numbers for screen, Excel and PDF', () => {
  const m = buildMatrix(REPORT, RANGE)
  const number = (c: unknown) => (c && typeof c === 'object' && 'value' in c ? (c as { value: number }).value : null)

  for (const fleet of [true, false]) {
    it(`agree on the total (${fleet ? 'fleet' : 'single'})`, () => {
      const one = fleet ? m : buildMatrix({ ...REPORT, devices: [DEVICES[0]], rows: REPORT.rows.filter((r) => r.deviceId === 1) }, RANGE)
      const grid = dailyGrid(one, fleet)
      const [daily] = kmSheets(one, [], fleet, String)
      const last = grid.foot[grid.foot.length - 1]
      // screen and PDF read the grid; the PDF prints it with cellText
      expect(last).toBe(one.total)
      expect(cellText(last)).toBe(formatNum(one.total))
      // Excel
      const xlsxFoot = daily.rows[daily.rows.length - 1]
      expect(number(xlsxFoot[xlsxFoot.length - 1])).toBe(one.total)
      // the visible cells add up to the same total
      const body = fleet ? one.rows.flatMap((r) => r.cells.map((c) => c.km)) : one.rows[0].cells.map((c) => c.km)
      expect(round2(body.reduce((a, b) => a + b, 0))).toBe(one.total)
    })
  }

  it('builds the two sheets with an empty Km cell for a trip without km', () => {
    const sheets = kmSheets(m, [trip(), trip({ km: null, id: 2 })], true, (id) => `D${id}`)
    expect(sheets.map((s) => s.name)).toEqual(['Por día', 'Viajes'])
    expect(sheets[1].columns.map((c) => c.header)).toEqual(['Móvil', 'Desde', 'Hasta', 'Km', 'Usuario', 'Nota'])
    expect(number(sheets[1].rows[0][3])).toBe(12.35)
    expect(sheets[1].rows[1][3]).toBeNull()
    expect(sheets[1].rows[0][0]).toBe('D1')
  })

  it('leaves no-data day cells empty in the Excel matrix', () => {
    const [daily] = kmSheets(m, [], true, String)
    expect(daily.rows[1][2]).toBeNull()
  })

  it('shares the trip grid with the exports', () => {
    expect(tripGrid([trip()], () => 'X')[0][3]).toBe(12.35)
  })
})

describe('barsSummary', () => {
  it('summarizes total, days and the busiest day for screen readers', () => {
    const one = buildMatrix({ ...REPORT, devices: [DEVICES[0]], rows: REPORT.rows.filter((r) => r.deviceId === 1) }, RANGE)
    const s = barsSummary(one)
    expect(s).toContain('3 días')
    expect(s).toContain('09/10/2026')
    expect(s).toContain(formatNum(10.01))
  })
})

describe('xlsxDate', () => {
  it('is UTC midnight of the day, whatever the local zone', () => {
    const c = xlsxDate('2026-10-07') as { value: Date }
    expect(c.value.toISOString()).toBe('2026-10-07T00:00:00.000Z')
  })
})

describe('meterDisplay offline', () => {
  const meter = (liveError: Meter['liveError']): Meter => ({
    deviceId: 1,
    baselineKm: 100,
    baselineSource: 'device',
    baselineAt: '2026-10-07T10:00:00.000Z',
    canReset: true,
    currentKm: null,
    currentSource: null,
    positionAt: null,
    partialKm: null,
    sourceMismatch: false,
    clamped: false,
    todayKm: null,
    liveError,
  })

  it.each(['traccar_unavailable', 'technical_token_missing', 'technical_token_no_access'] as const)('%s is offline', (e) => {
    expect(meterDisplay(meter(e)).offline).toBe(true)
  })

  it('a healthy or no-position meter is not offline', () => {
    expect(meterDisplay(meter(null)).offline).toBe(false)
    expect(meterDisplay(meter('no_position')).offline).toBe(false)
  })

  it('only a lost technical-token access is flagged as no access', () => {
    expect(meterDisplay(meter('technical_token_no_access')).noAccess).toBe(true)
    expect(meterDisplay(meter('traccar_unavailable')).noAccess).toBe(false)
    expect(meterDisplay(meter(null)).noAccess).toBe(false)
  })
})
