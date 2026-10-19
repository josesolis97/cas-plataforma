import { describe, expect, it } from 'vitest'
import type { GeofenceInterval } from '@/api'
import { toStays, toUnitStays, totalsByGeofence } from './intervals'

const FROM = new Date('2026-03-02T08:00:00Z')
const TO = new Date('2026-03-02T18:00:00Z')
// "Ahora" después del período, para que las estadías abiertas no dependan del reloj real
const NOW = new Date('2026-03-03T00:00:00Z').getTime()
const MIN = 60_000
const d = (hhmm: string) => new Date(`2026-03-02T${hhmm}:00Z`)
const at = (hhmm: string) => d(hhmm).toISOString()

const iv = (unitId: number, geofenceId: number, start: string, end: string | null): GeofenceInterval => ({
  unitId,
  geofenceId,
  start: d(start),
  end: end === null ? null : d(end),
})

const stays = (list: GeofenceInterval[], to = TO, now = NOW) => toStays(list, FROM, to, now)
const unit = (list: GeofenceInterval[], minStayMs = 0) => toUnitStays(stays(list), FROM, TO, { minStayMs, now: NOW })[0]

describe('toStays', () => {
  it('computes the duration of a closed interval', () => {
    const [s] = stays([iv(1, 10, '09:00', '10:30')])
    expect(s).toMatchObject({ unitId: 1, geofenceId: 10, start: at('09:00'), end: at('10:30'), durationMs: 90 * MIN })
    expect(s).toMatchObject({ beforePeriod: false, stillInside: false, partial: false })
  })

  it('sorts by entry time, then unit, then geofence', () => {
    const out = stays([
      iv(2, 10, '10:00', '11:00'),
      iv(1, 20, '09:00', '09:30'),
      iv(1, 10, '10:00', '10:30'),
      iv(1, 5, '10:00', '10:10'),
    ])
    expect(out.map((s) => [s.unitId, s.geofenceId, s.start])).toEqual([
      [1, 20, at('09:00')],
      [1, 5, at('10:00')],
      [1, 10, at('10:00')],
      [2, 10, at('10:00')],
    ])
  })

  it('marks an interval that starts at or before the period start as beforePeriod, with the time clipped', () => {
    const [a, b] = stays([iv(1, 10, '07:00', '09:00'), iv(2, 10, '08:00', '08:30')])
    expect(a).toMatchObject({ beforePeriod: true, partial: true, durationMs: 60 * MIN })
    // empezar justo en `from` también toca el borde
    expect(b).toMatchObject({ beforePeriod: true, partial: true, durationMs: 30 * MIN })
  })

  it('does not claim beforePeriod when the interval starts after the period start', () => {
    const [s] = stays([iv(1, 10, '08:01', '09:00')])
    expect(s.beforePeriod).toBe(false)
    expect(s.partial).toBe(false)
  })

  it('treats a null end as still inside up to the end of the period', () => {
    const [s] = stays([iv(1, 10, '16:00', null)])
    expect(s).toMatchObject({ end: null, stillInside: true, partial: true, durationMs: 120 * MIN })
  })

  it('marks an interval that reaches the period end as still inside, clipped to it', () => {
    const [s, t] = stays([iv(1, 10, '17:00', '18:00'), iv(1, 11, '17:00', '19:00')])
    expect(s).toMatchObject({ stillInside: true, durationMs: 60 * MIN })
    expect(t).toMatchObject({ stillInside: true, durationMs: 60 * MIN })
  })

  it('ends an open interval at now when the period ends in the future', () => {
    const now = new Date('2026-03-02T12:00:00Z').getTime()
    const [s] = stays([iv(1, 10, '11:00', null)], new Date('2026-03-03T00:00:00Z'), now)
    expect(s).toMatchObject({ stillInside: true, durationMs: 60 * MIN })
  })

  it('never returns a negative duration', () => {
    const [s] = stays([iv(1, 10, '20:00', null)])
    expect(s.durationMs).toBe(0)
  })
})

describe('totalsByGeofence', () => {
  it('counts visits, distinct units and time, from the most visited geofence', () => {
    const totals = totalsByGeofence(
      stays([
        iv(1, 10, '09:00', '10:00'),
        iv(2, 10, '09:00', '09:30'),
        iv(1, 10, '11:00', '11:10'),
        iv(1, 20, '12:00', '13:00'),
      ]),
    )
    expect(totals).toEqual([
      { geofenceId: 10, visits: 3, units: 2, durationMs: 100 * MIN },
      { geofenceId: 20, visits: 1, units: 1, durationMs: 60 * MIN },
    ])
  })
})

describe('toUnitStays', () => {
  it('computes travel between stays as time outside every geofence', () => {
    const u = unit([iv(1, 10, '09:00', '10:00'), iv(1, 20, '10:45', '11:00')])
    expect(u.stays.map((s) => s.travelMs)).toEqual([null, 45 * MIN])
    expect(u.totals).toEqual({ entries: 2, insideMs: 75 * MIN, travelMs: 45 * MIN })
  })

  it('does not count travel while inside a nested geofence', () => {
    const u = unit([
      iv(1, 1, '09:00', '10:30'), // Ciudad
      iv(1, 2, '09:30', '10:00'), // Depósito, dentro de Ciudad
      iv(1, 2, '11:00', '11:30'),
    ])
    expect(u.stays.map((s) => s.travelMs)).toEqual([null, null, 30 * MIN])
    expect(u.totals.travelMs).toBe(30 * MIN)
  })

  it('counts time inside as the union of overlapping stays', () => {
    const u = unit([iv(1, 1, '09:00', '10:30'), iv(1, 2, '09:30', '10:00')])
    expect(u.totals.insideMs).toBe(90 * MIN)
    expect(u.totals.entries).toBe(2)
  })

  it('handles overlapping non-nested geofences', () => {
    const u = unit([iv(1, 1, '09:00', '10:00'), iv(1, 2, '09:30', '10:30'), iv(1, 3, '11:00', '11:30')])
    expect(u.stays.map((s) => s.travelMs)).toEqual([null, null, 30 * MIN])
    expect(u.totals).toEqual({ entries: 3, insideMs: 120 * MIN, travelMs: 30 * MIN })
  })

  it('drops stays shorter than minStay and measures travel from the previous kept stay', () => {
    const u = unit(
      [iv(1, 10, '09:00', '10:00'), iv(1, 20, '10:10', '10:11'), iv(1, 30, '10:40', '11:00')],
      2 * MIN,
    )
    expect(u.stays.map((s) => s.geofenceId)).toEqual([10, 30])
    expect(u.stays[1].travelMs).toBe(40 * MIN)
    expect(u.totals).toEqual({ entries: 2, insideMs: 80 * MIN, travelMs: 40 * MIN })
  })

  it('keeps short stays when minStay is 0', () => {
    expect(unit([iv(1, 10, '09:00', '09:01')]).stays).toHaveLength(1)
  })

  it('leaves travel null on the first kept stay when minStay removes the earlier one', () => {
    const u = unit([iv(1, 10, '09:00', '09:01'), iv(1, 20, '10:00', '11:00')], 2 * MIN)
    expect(u.stays[0]).toMatchObject({ geofenceId: 20, travelMs: null })
    expect(u.totals.travelMs).toBe(0)
  })

  it('never filters an edge stay by minStay', () => {
    const u = unit([iv(1, 10, '07:00', '08:01'), iv(1, 20, '08:30', '09:00'), iv(1, 30, '17:59', null)], 2 * MIN)
    expect(u.stays.map((s) => s.geofenceId)).toEqual([10, 20, 30])
    // el traslado cuenta desde el fin de la estadía recortada; la que viene de antes no tiene traslado
    expect(u.stays.map((s) => s.travelMs)).toEqual([null, 29 * MIN, 539 * MIN])
    expect(u.stays[0]).toMatchObject({ beforePeriod: true, durationMs: MIN })
  })

  it('does not count a beforePeriod stay as an entry', () => {
    const u = unit([iv(1, 10, '07:00', '09:00'), iv(1, 20, '09:20', '10:00')])
    expect(u.totals.entries).toBe(1)
    expect(u.stays[1].travelMs).toBe(20 * MIN)
  })

  it('isolates units from each other and sorts them by id', () => {
    const [a, b] = toUnitStays(
      stays([iv(2, 10, '09:00', '10:00'), iv(1, 10, '09:10', '09:20'), iv(1, 20, '09:50', '10:30')]),
      FROM,
      TO,
      { minStayMs: 0, now: NOW },
    )
    expect([a.unitId, b.unitId]).toEqual([1, 2])
    expect(a.stays[1].travelMs).toBe(30 * MIN)
    expect(b.totals.travelMs).toBe(0)
  })

  it('handles a zero-length stay', () => {
    const u = unit([iv(1, 10, '09:00', '09:00')])
    expect(u.stays[0].durationMs).toBe(0)
    expect(u.totals.insideMs).toBe(0)
  })

  it('ends an open stay at now when the period ends in the future', () => {
    const now = new Date('2026-03-02T12:00:00Z').getTime()
    const future = new Date('2026-03-03T00:00:00Z')
    const [u] = toUnitStays(toStays([iv(1, 10, '11:00', null)], FROM, future, now), FROM, future, { minStayMs: 0, now })
    expect(u.totals.insideMs).toBe(60 * MIN)
  })

  it('keeps inside + travel within the period length', () => {
    const cases = [
      [iv(1, 1, '09:00', '10:30'), iv(1, 2, '09:30', '10:00')],
      [iv(1, 1, '07:00', '09:00'), iv(1, 2, '09:20', '12:00'), iv(1, 3, '17:00', null)],
      [iv(1, 1, '08:00', '18:00')],
      [iv(1, 1, '07:00', '08:00'), iv(1, 2, '08:00', '09:00'), iv(1, 3, '09:00', null)],
    ]
    for (const list of cases) {
      const { insideMs, travelMs } = unit(list).totals
      expect(insideMs + travelMs).toBeLessThanOrEqual(TO.getTime() - FROM.getTime())
    }
  })
})
