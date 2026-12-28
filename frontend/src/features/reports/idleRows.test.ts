import { describe, expect, it } from 'vitest'
import type { Group } from '@/api'
import type { IdleEpisode } from '@/features/odometer/service'
import { dayjs } from '@/lib/format'
import {
  defaultIdleRange,
  defaultMinMinutes,
  formatHm,
  dayLabel,
  groupUnitIds,
  hoursText,
  idleByDay,
  idleDaily,
  idleEpisodes,
  idleGroups,
  idleRangeError,
  idleSheets,
  idleTotals,
  pendingDevices,
  pendingNotice,
} from './idleRows'

const MIN = 60_000

/** Episodio de `min` minutos del vehículo `deviceId` el día `date` (YYYY-MM-DD) a las `h` UTC */
const ep = (deviceId: number, date: string, h: number, min: number, extra: Partial<IdleEpisode> = {}): IdleEpisode => {
  const startedAt = `${date}T${String(h).padStart(2, '0')}:00:00.000Z`
  return {
    deviceId,
    startedAt,
    endedAt: new Date(Date.parse(startedAt) + min * MIN).toISOString(),
    durationMs: min * MIN,
    lat: -34.5,
    lng: -58.7,
    date,
    ...extra,
  }
}

describe('idleGroups / defaultMinMinutes / groupUnitIds', () => {
  const groups: Group[] = [
    { id: 1, name: 'Zeta', parentId: null, idleMinutes: 10 },
    { id: 2, name: 'Sin ralentí', parentId: null },
    { id: 3, name: 'Alfa', parentId: null, idleMinutes: 15 },
    { id: 4, name: 'Zeta / Base', parentId: 1 },
    { id: 5, name: 'Zeta / Base / Taller', parentId: 4 },
  ]

  it('lists only groups with the idle control on, by name', () => {
    expect(idleGroups(groups).map((g) => g.id)).toEqual([3, 1])
  })

  it('starts the minimum at the group minutes, rounded down to an option', () => {
    expect(defaultMinMinutes(10)).toBe(10)
    expect(defaultMinMinutes(12)).toBe(10)
    expect(defaultMinMinutes(90)).toBe(60)
    expect(defaultMinMinutes(undefined)).toBe(10)
  })

  it('takes the units of the group and of all its subgroups', () => {
    const units = [
      { id: 476, groupId: 1 },
      { id: 9, groupId: 5 },
      { id: 7, groupId: 2 },
      { id: 8, groupId: null },
    ]
    expect(groupUnitIds(1, groups, units)).toEqual([9, 476])
    expect(groupUnitIds(3, groups, units)).toEqual([])
  })
})

describe('idleRangeError / defaultIdleRange', () => {
  it('accepts up to 31 days, both ends included', () => {
    expect(idleRangeError('2026-12-01', '2026-12-31')).toBeNull()
    expect(idleRangeError('2026-12-01', '2027-01-01')).toBe('El rango máximo es de 31 días.')
  })
  it('rejects an inverted or invalid range', () => {
    expect(idleRangeError('2026-12-10', '2026-12-09')).toMatch(/anterior/)
    expect(idleRangeError('', '2026-12-09')).toBe('Fechas no válidas.')
    expect(idleRangeError('10/12/2026', '2026-12-09')).toBe('Fechas no válidas.')
  })
  it('defaults to the last 7 closed days', () => {
    expect(defaultIdleRange(dayjs('2026-12-27T10:00:00'))).toEqual({ from: '2026-12-20', to: '2026-12-26' })
  })
})

describe('idleEpisodes / idleTotals / pendingDevices', () => {
  const all = [ep(1, '2026-12-26', 15, 30), ep(2, '2026-12-26', 9, 4), ep(1, '2026-12-26', 8, 10)]

  it('keeps episodes of at least the minimum, oldest first', () => {
    const eps = idleEpisodes(all, 10)
    expect(eps.map((e) => e.durationMs / MIN)).toEqual([10, 30])
    expect(idleTotals(eps)).toEqual({ episodes: 2, idleMs: 40 * MIN, units: 1 })
  })

  it('counts the vehicles whose closed days are not all calculated yet', () => {
    const devices = [
      { id: 1, processedDays: 7 },
      { id: 2, processedDays: 3 },
      { id: 3, processedDays: 0 },
    ]
    expect(pendingDevices(devices, 7)).toBe(2)
  })

  it('promises to complete only the days cas-odometer can still calculate', () => {
    const now = new Date(2026, 11, 28, 13)
    expect(pendingNotice(0, '2026-11-01', now)).toBeNull()
    expect(pendingNotice(15, '2026-11-28', now)).toBe(
      'Faltan calcular días de este período en 15 vehículos. Se completan durante la noche, mientras el grupo tenga activado el control.',
    )
    expect(pendingNotice(1, '2026-11-27', now)).toBe(
      'Faltan calcular días de este período en 1 vehículo. Durante la noche se completan solo los días desde el 28/11/2026; los anteriores que falten ya no se calculan.',
    )
  })
})

describe('idleDaily', () => {
  it('sums idle time per unit and stored local day, busiest unit first', () => {
    const eps = [ep(1, '2026-12-25', 10, 10), ep(1, '2026-12-26', 23, 20), ep(2, '2026-12-26', 8, 45), ep(2, '2026-12-28', 8, 5)]
    const d = idleDaily(eps, '2026-12-25', '2026-12-27')
    expect(d.dates).toEqual(['2026-12-25', '2026-12-26', '2026-12-27'])
    expect(d.rows.map((r) => r.unitId)).toEqual([2, 1])
    expect(d.rows[0].cells.map((ms) => ms / MIN)).toEqual([0, 45, 0]) // la del 28 queda fuera del período
    expect(d.rows[1].cells.map((ms) => ms / MIN)).toEqual([10, 20, 0])
    expect(d.totals.map((ms) => ms / MIN)).toEqual([10, 65, 0])
    expect(d.total).toBe(75 * MIN)
  })
})

describe('formatting and export', () => {
  it('formats hours:minutes rounded to the minute', () => {
    expect(formatHm(0)).toBe('0:00')
    expect(formatHm(45 * MIN)).toBe('0:45')
    expect(formatHm(125 * MIN + 29_000)).toBe('2:05')
  })

  it('exports one sheet of episodes and one per day with a totals row', () => {
    const eps = [ep(1, '2026-12-26', 8, 10), ep(2, '2026-12-26', 9, 20)]
    const address = (e: IdleEpisode) => (e.deviceId === 1 ? 'San Martín 100, Pilar' : null)
    const sheets = idleSheets(eps, idleDaily(eps, '2026-12-26', '2026-12-26'), (id) => `U${id}`, address)
    expect(sheets.map((x) => x.name)).toEqual(['Episodios', 'Por día', 'Resumen'])
    expect(sheets[0].rows).toHaveLength(2)
    expect(sheets.flatMap((x) => x.columns.map((c) => c.header)).some((h) => /latitud|longitud/i.test(h))).toBe(false)
    const places = sheets[0].rows.map((r) => (r.at(-1) as { value: string }).value).sort()
    expect(places).toEqual(['San Martín 100, Pilar', 'Sin dirección'])
    expect(sheets[1].rows).toHaveLength(2)
    expect(sheets[2].columns.map((c) => c.header)).toEqual(['Día', 'U2', 'U1', 'Total'])
    expect(sheets[2].rows).toHaveLength(2)
  })
})

describe('idleByDay', () => {
  it('has a row per vehicle and day, newest day first and busiest vehicle first, with its longest episode', () => {
    const long = ep(1, '2026-12-26', 15, 30)
    const rows = idleByDay([ep(1, '2026-12-25', 9, 90), ep(1, '2026-12-26', 8, 10), long, ep(2, '2026-12-26', 8, 60)])
    expect(rows.map((r) => [r.date, r.unitId, r.count, r.totalMs / MIN])).toEqual([
      ['2026-12-26', 2, 1, 60],
      ['2026-12-26', 1, 2, 40],
      ['2026-12-25', 1, 1, 90],
    ])
    expect(rows[1].longest).toBe(long)
  })

  it('reads as plain day and hours', () => {
    expect(dayLabel('2026-12-26')).toBe('Sáb 26/12')
    const e = ep(1, '2026-12-26', 15, 30)
    expect(hoursText(e)).toBe(`${dayjs(e.startedAt).format('HH:mm')} a ${dayjs(e.endedAt).format('HH:mm')}`)
  })
})
