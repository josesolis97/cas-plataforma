import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UnitEvent } from '@/api'
import { toTimeline } from './timeline'

const FROM = new Date('2026-03-02T08:00:00Z')
const TO = new Date('2026-03-02T18:00:00Z')
const MIN = 60_000
const at = (hhmm: string) => `2026-03-02T${hhmm}:00Z`

let seq = 0
const ev = (unitId: number, geofenceId: number, kind: 'enter' | 'exit', hhmm: string): UnitEvent => ({
  id: ++seq,
  unitId,
  type: kind === 'enter' ? 'geofenceEnter' : 'geofenceExit',
  time: at(hhmm),
  positionId: null,
  geofenceId,
  media: null,
  attributes: {},
})

const run = (events: UnitEvent[], minStayMs = 0) => toTimeline(events, FROM, TO, { minStayMs })
const only = (events: UnitEvent[], minStayMs = 0) => run(events, minStayMs)[0]

// Fija "ahora" después del período para que las estadías abiertas no dependan del reloj real
const NOW = new Date('2026-03-03T00:00:00Z')
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})
afterEach(() => vi.useRealTimers())

describe('toTimeline', () => {
  it('pairs an enter and an exit, with time inside on the exit', () => {
    const u = only([ev(1, 10, 'enter', '09:00'), ev(1, 10, 'exit', '10:30')])
    expect(u.rows.map((r) => [r.kind, r.time])).toEqual([
      ['enter', at('09:00')],
      ['exit', at('10:30')],
    ])
    expect(u.rows[0].travelMs).toBeNull()
    expect(u.rows[1].insideMs).toBe(90 * MIN)
    expect(u.totals).toEqual({ entries: 1, insideMs: 90 * MIN, travelMs: 0 })
  })

  it('computes travel between stays as time outside every geofence', () => {
    const u = only([
      ev(1, 10, 'enter', '09:00'),
      ev(1, 10, 'exit', '10:00'),
      ev(1, 20, 'enter', '10:45'),
      ev(1, 20, 'exit', '11:00'),
    ])
    expect(u.rows[2].travelMs).toBe(45 * MIN)
    expect(u.totals.travelMs).toBe(45 * MIN)
  })

  it('does not count travel while inside a nested geofence', () => {
    const u = only([
      ev(1, 1, 'enter', '09:00'), // Ciudad
      ev(1, 2, 'enter', '09:30'), // Depósito, dentro de Ciudad
      ev(1, 2, 'exit', '10:00'),
      ev(1, 1, 'exit', '10:30'),
      ev(1, 2, 'enter', '11:00'),
    ])
    const enters = u.rows.filter((r) => r.kind === 'enter')
    expect(enters.map((r) => r.travelMs)).toEqual([null, null, 30 * MIN])
    expect(u.totals.travelMs).toBe(30 * MIN)
  })

  it('flags an exit without enter as beforePeriod with a lower-bound time inside', () => {
    const u = only([ev(1, 10, 'exit', '09:00')])
    expect(u.rows).toHaveLength(1)
    expect(u.rows[0]).toMatchObject({
      kind: 'exit',
      beforePeriod: true,
      insideMs: 60 * MIN,
    })
  })

  it('flags an open enter as stillInside up to the end of the period', () => {
    const u = only([ev(1, 10, 'enter', '16:00')])
    expect(u.rows[0]).toMatchObject({
      kind: 'enter',
      stillInside: true,
      insideMs: 120 * MIN,
    })
    expect(u.totals.insideMs).toBe(120 * MIN)
  })

  it('measures travel from the end of a beforePeriod stay', () => {
    const u = only([ev(1, 10, 'exit', '09:00'), ev(1, 20, 'enter', '09:20')])
    expect(u.rows[1].travelMs).toBe(20 * MIN)
  })

  it('puts exits before enters on the same timestamp', () => {
    const u = only([ev(1, 20, 'enter', '10:00'), ev(1, 10, 'enter', '09:00'), ev(1, 10, 'exit', '10:00')])
    expect(u.rows.map((r) => [r.kind, r.geofenceId])).toEqual([
      ['enter', 10],
      ['exit', 10],
      ['enter', 20],
    ])
    expect(u.rows[2].travelMs).toBe(0)
  })

  it('dedupes identical events', () => {
    const u = only([
      ev(1, 10, 'enter', '09:00'),
      ev(1, 10, 'enter', '09:00'),
      ev(1, 10, 'exit', '10:00'),
      ev(1, 10, 'exit', '10:00'),
    ])
    expect(u.rows).toHaveLength(2)
    expect(u.totals.entries).toBe(1)
  })

  it('keeps the first enter when two arrive in a row', () => {
    const u = only([ev(1, 10, 'enter', '09:00'), ev(1, 10, 'enter', '09:30'), ev(1, 10, 'exit', '10:00')])
    expect(u.rows.map((r) => r.time)).toEqual([at('09:00'), at('10:00')])
    expect(u.rows[1].insideMs).toBe(60 * MIN)
  })

  it('drops stays shorter than minStay (enter and exit) and keeps travel correct', () => {
    const events = [
      ev(1, 10, 'enter', '09:00'),
      ev(1, 10, 'exit', '10:00'),
      ev(1, 20, 'enter', '10:10'), // pasada de 1 min
      ev(1, 20, 'exit', '10:11'),
      ev(1, 30, 'enter', '10:40'),
      ev(1, 30, 'exit', '11:00'),
    ]
    const u = only(events, 2 * MIN)
    expect(u.rows.map((r) => [r.kind, r.geofenceId])).toEqual([
      ['enter', 10],
      ['exit', 10],
      ['enter', 30],
      ['exit', 30],
    ])
    // el traslado cuenta desde la salida de la geocerca 10, no desde la pasada filtrada
    expect(u.rows[2].travelMs).toBe(40 * MIN)
    expect(u.totals).toEqual({
      entries: 2,
      insideMs: 80 * MIN,
      travelMs: 40 * MIN,
    })
  })

  it('keeps short stays when minStay is 0', () => {
    const u = only([ev(1, 10, 'enter', '09:00'), ev(1, 10, 'exit', '09:01')])
    expect(u.rows).toHaveLength(2)
  })

  it('totals entries, time inside and travel per unit', () => {
    const u = only([
      ev(1, 10, 'enter', '09:00'),
      ev(1, 10, 'exit', '10:00'),
      ev(1, 20, 'enter', '10:30'),
      ev(1, 20, 'exit', '11:00'),
      ev(1, 10, 'enter', '12:00'),
      ev(1, 10, 'exit', '12:30'),
    ])
    expect(u.totals).toEqual({
      entries: 3,
      insideMs: 120 * MIN,
      travelMs: 90 * MIN,
    })
  })

  it('isolates units from each other', () => {
    const [a, b] = run([
      ev(2, 10, 'enter', '09:00'),
      ev(1, 10, 'enter', '09:10'),
      ev(2, 10, 'exit', '10:00'),
      ev(1, 10, 'exit', '09:20'),
      ev(1, 20, 'enter', '09:50'),
    ])
    expect([a.unitId, b.unitId]).toEqual([1, 2])
    expect(a.rows.find((r) => r.geofenceId === 20)?.travelMs).toBe(30 * MIN)
    expect(b.rows).toHaveLength(2)
    expect(b.totals.travelMs).toBe(0)
  })

  it('ignores events that are not geofence enters or exits', () => {
    const other = { ...ev(1, 10, 'enter', '09:00'), type: 'ignitionOn' }
    expect(run([other])).toEqual([])
  })

  it('keeps a stay that began before the period even if it is shorter than minStay', () => {
    const u = only([ev(1, 10, 'exit', '08:01'), ev(1, 20, 'enter', '08:30'), ev(1, 20, 'exit', '09:00')], 2 * MIN)
    expect(u.rows[0]).toMatchObject({
      kind: 'exit',
      geofenceId: 10,
      beforePeriod: true,
      insideMs: MIN,
    })
    // el traslado cuenta desde la salida de la estadía recortada
    expect(u.rows[1].travelMs).toBe(29 * MIN)
  })

  it('keeps a stay still open at the end of the period even if it is shorter than minStay', () => {
    const u = only([ev(1, 10, 'enter', '17:59')], 2 * MIN)
    expect(u.rows).toHaveLength(1)
    expect(u.rows[0]).toMatchObject({
      kind: 'enter',
      stillInside: true,
      insideMs: MIN,
    })
  })

  it('counts time inside as the union of overlapping stays', () => {
    const u = only([
      ev(1, 1, 'enter', '09:00'),
      ev(1, 2, 'enter', '09:30'),
      ev(1, 2, 'exit', '10:00'),
      ev(1, 1, 'exit', '10:30'),
    ])
    expect(u.totals.insideMs).toBe(90 * MIN)
    expect(u.totals.entries).toBe(2)
  })

  it('handles overlapping non-nested geofences', () => {
    const u = only([
      ev(1, 1, 'enter', '09:00'),
      ev(1, 2, 'enter', '09:30'),
      ev(1, 1, 'exit', '10:00'),
      ev(1, 2, 'exit', '10:30'),
      ev(1, 3, 'enter', '11:00'),
      ev(1, 3, 'exit', '11:30'),
    ])
    const enters = u.rows.filter((r) => r.kind === 'enter')
    expect(enters.map((r) => r.travelMs)).toEqual([null, null, 30 * MIN])
    expect(u.totals).toEqual({
      entries: 3,
      insideMs: 120 * MIN,
      travelMs: 30 * MIN,
    })
  })

  it('keeps inside + travel within the period length', () => {
    const sequences = [
      [ev(1, 1, 'enter', '09:00'), ev(1, 2, 'enter', '09:30'), ev(1, 2, 'exit', '10:00'), ev(1, 1, 'exit', '10:30')],
      [ev(1, 1, 'exit', '09:00'), ev(1, 2, 'enter', '09:20'), ev(1, 2, 'exit', '12:00'), ev(1, 3, 'enter', '17:00')],
      [ev(1, 1, 'enter', '08:00'), ev(1, 1, 'exit', '18:00')],
      [ev(1, 1, 'exit', '08:00'), ev(1, 2, 'enter', '08:00'), ev(1, 2, 'exit', '09:00'), ev(1, 3, 'enter', '09:00')],
    ]
    for (const events of sequences) {
      const { insideMs, travelMs } = only(events).totals
      expect(insideMs + travelMs).toBeLessThanOrEqual(TO.getTime() - FROM.getTime())
    }
  })

  it('pairs a zero-length stay of the same geofence', () => {
    const u = only([ev(1, 10, 'enter', '09:00'), ev(1, 10, 'exit', '09:00')])
    expect(u.rows.map((r) => [r.kind, r.beforePeriod, r.stillInside])).toEqual([
      ['enter', false, false],
      ['exit', false, false],
    ])
    expect(u.rows[1].insideMs).toBe(0)
    expect(u.totals.insideMs).toBe(0)
  })

  it('ends an open stay at now when the period ends in the future', () => {
    vi.setSystemTime(new Date('2026-03-02T12:00:00Z'))
    const future = new Date('2026-03-03T00:00:00Z')
    const [u] = toTimeline([ev(1, 10, 'enter', '11:00')], FROM, future, {
      minStayMs: 0,
    })
    expect(u.rows[0]).toMatchObject({ stillInside: true, insideMs: 60 * MIN })
    expect(u.totals.insideMs).toBe(60 * MIN)
  })

  it('leaves travel null on the first kept stay when minStay removes the earlier one', () => {
    const u = only(
      [
        ev(1, 10, 'enter', '09:00'),
        ev(1, 10, 'exit', '09:01'),
        ev(1, 20, 'enter', '10:00'),
        ev(1, 20, 'exit', '11:00'),
      ],
      2 * MIN,
    )
    expect(u.rows[0]).toMatchObject({
      kind: 'enter',
      geofenceId: 20,
      travelMs: null,
    })
    expect(u.totals.travelMs).toBe(0)
  })
})
