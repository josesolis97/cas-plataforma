import { describe, expect, it, vi } from 'vitest'
import type { Group } from '@/api'
import { eventLabel, formatLastReport } from './format'
import { currentIdle, findIdleStart, idleMinutesFor, sumIdle } from './idle'

const groups: Group[] = [
  { id: 96, name: 'Normed SA', parentId: null, idleMinutes: 10 },
  { id: 97, name: 'Normed / Base', parentId: 96 },
  { id: 98, name: 'Propio', parentId: 96, idleMinutes: 15 },
  { id: 99, name: 'Otro cliente', parentId: null },
]

describe('idleMinutesFor', () => {
  it('uses the unit group or its closest ancestor with the control on', () => {
    expect(idleMinutesFor(96, groups)).toBe(10)
    expect(idleMinutesFor(97, groups)).toBe(10)
    expect(idleMinutesFor(98, groups)).toBe(15)
    expect(idleMinutesFor(99, groups)).toBeUndefined()
    expect(idleMinutesFor(null, groups)).toBeUndefined()
    expect(idleMinutesFor(96, undefined)).toBeUndefined()
  })

  it('stops on a parent cycle', () => {
    const loop: Group[] = [
      { id: 1, name: 'A', parentId: 2 },
      { id: 2, name: 'B', parentId: 1 },
    ]
    expect(idleMinutesFor(1, loop)).toBeUndefined()
  })
})

describe('eventLabel for the idle alarm', () => {
  it('reads as engine on without movement, with the minutes when known', () => {
    expect(eventLabel('alarm', { alarm: 'idle' }, { idleMinutes: 10 })).toBe('Motor encendido sin movimiento hace más de 10 min')
    expect(eventLabel('alarm', { alarm: 'idle' })).toBe('Motor encendido sin movimiento')
    expect(eventLabel('alarm', { alarm: 'sos' })).toBe('Alarma: SOS')
  })
})

const T = Date.parse('2026-12-28T14:00:00Z')
const fix = (min: number, speedKmh = 0, ignition: boolean | null = true) => ({
  time: new Date(T + min * 60_000).toISOString(),
  speedKmh,
  ignition,
})
const every2 = (from: number, to: number) => Array.from({ length: (to - from) / 2 + 1 }, (_, i) => fix(from + i * 2))

describe('currentIdle', () => {
  it('starts after the last movement, whatever the order of the fixes', () => {
    expect(currentIdle([fix(6), fix(0), fix(4), fix(2, 20)])).toEqual({ startMs: T + 4 * 60_000, open: false })
  })

  it('is cut by ignition off or unknown and by a gap longer than 5 min', () => {
    expect(currentIdle([fix(0), fix(1, 0, false), fix(2)])?.startMs).toBe(T + 2 * 60_000)
    expect(currentIdle([fix(0), fix(1, 0, null), fix(2)])?.startMs).toBe(T + 2 * 60_000)
    expect(currentIdle([fix(0), fix(6), fix(8)])).toEqual({ startMs: T + 6 * 60_000, open: false })
  })

  it('is null when the last fix is not idle or there are none', () => {
    expect(currentIdle([fix(0), fix(1, 10)])).toBeNull()
    expect(currentIdle([])).toBeNull()
  })
})

describe('findIdleStart', () => {
  const loader = (all: ReturnType<typeof fix>[]) => vi.fn(async (from: Date) => all.filter((p) => Date.parse(p.time) >= from.getTime()))

  it('asks once when the start is inside the first hour', async () => {
    const load = loader([fix(-10, 30), ...every2(-4, 0)])
    expect(await findIdleStart(T, load)).toEqual({ startMs: T - 4 * 60_000, open: false })
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('widens the window when the first hour is all idle', async () => {
    const load = loader([fix(-92, 30), ...every2(-90, 0)])
    expect(await findIdleStart(T, load)).toEqual({ startMs: T - 90 * 60_000, open: false })
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('stays open when the whole 24 h are idle', async () => {
    expect((await findIdleStart(T, loader(every2(-1500, 0))))?.open).toBe(true)
  })

  it('does not widen when the window starts with a gap', async () => {
    const load = loader(every2(-10, 0))
    expect(await findIdleStart(T, load)).toEqual({ startMs: T - 10 * 60_000, open: false })
    expect(load).toHaveBeenCalledTimes(1)
  })
})

describe('formatLastReport', () => {
  it('says it is the age of the data', () => {
    expect(formatLastReport(fix(0).time, T + 4 * 60_000)).toBe('Último dato hace 4 min')
    expect(formatLastReport(fix(0).time, T)).toBe('Último dato ahora')
    expect(formatLastReport(null)).toBe('Sin datos')
  })
})

describe('sumIdle', () => {
  it('adds up the time and counts the episodes that reached the limit', () => {
    const min = (m: number) => ({ durationMs: m * 60_000 })
    expect(sumIdle([min(2), min(10), min(25)], 10)).toEqual({ ms: 37 * 60_000, count: 3, over: 2 })
    expect(sumIdle([], 10)).toEqual({ ms: 0, count: 0, over: 0 })
  })
})
