import { describe, expect, it } from 'vitest'
import type { UnitEvent } from '@/api'
import { DEFAULT_MIN_STAY_MS, applyMinStay, insideMs, toStays, toUnitStays, totalsByGeofence, type Stay } from './intervals'

const FROM = new Date('2026-03-02T08:00:00Z')
const TO = new Date('2026-03-02T18:00:00Z')
// "Ahora" después del período, para que las estadías abiertas no dependan del reloj real
const NOW = new Date('2026-03-03T00:00:00Z').getTime()
const MIN = 60_000
const d = (hhmm: string) => new Date(`2026-03-02T${hhmm}:00Z`)
const at = (hhmm: string) => d(hhmm).toISOString()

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

/** Estadía armada con eventos: (unidad, geocerca, entrada, salida | null) */
const iv = (unitId: number, geofenceId: number, start: string, end: string | null): UnitEvent[] => [
  ev(unitId, geofenceId, 'enter', start),
  ...(end === null ? [] : [ev(unitId, geofenceId, 'exit', end)]),
]

const stays = (events: UnitEvent[], to = TO, now = NOW) => toStays(events, FROM, to, now)
const flat = (...lists: UnitEvent[][]) => lists.flat()
const unit = (events: UnitEvent[], minStayMs = 0) => toUnitStays(stays(events), FROM, TO, { minStayMs, now: NOW })[0]

/** Referencia: el emparejamiento de /api/reports/geofences del servidor (solo visitas completas) */
function serverIntervals(events: UnitEvent[]) {
  const sorted = events
    .filter((e) => e.geofenceId && Date.parse(e.time) >= FROM.getTime() && Date.parse(e.time) <= TO.getTime())
    .sort((a, b) => Date.parse(a.time) - Date.parse(b.time))
  const open = new Map<string, number>()
  const out: { unitId: number; geofenceId: number; start: string; end: string }[] = []
  for (const e of sorted) {
    const key = `${e.unitId}:${e.geofenceId}`
    if (e.type === 'geofenceEnter') open.set(key, Date.parse(e.time))
    else if (open.has(key) && Date.parse(e.time) >= open.get(key)!) {
      out.push({ unitId: e.unitId, geofenceId: e.geofenceId!, start: new Date(open.get(key)!).toISOString(), end: e.time })
      open.delete(key)
    }
  }
  return out.sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
}
const complete = (list: Stay[]) =>
  list.filter((s) => s.complete).map((s) => ({ unitId: s.unitId, geofenceId: s.geofenceId, start: s.start, end: s.end }))

describe('toStays', () => {
  it('computes the duration of a closed visit', () => {
    const [s] = stays(iv(1, 10, '09:00', '10:30'))
    expect(s).toMatchObject({ unitId: 1, geofenceId: 10, start: at('09:00'), end: at('10:30'), durationMs: 90 * MIN })
    expect(s).toMatchObject({ beforePeriod: false, stillInside: false, complete: true })
  })

  it('sorts by entry time, then unit, then geofence', () => {
    const out = stays(
      flat(iv(2, 10, '10:00', '11:00'), iv(1, 20, '09:00', '09:30'), iv(1, 10, '10:00', '10:30'), iv(1, 5, '10:00', '10:10')),
    )
    expect(out.map((s) => [s.unitId, s.geofenceId, s.start])).toEqual([
      [1, 20, at('09:00')],
      [1, 5, at('10:00')],
      [1, 10, at('10:00')],
      [2, 10, at('10:00')],
    ])
  })

  it('turns an exit without enter into a beforePeriod stay that starts at the period start', () => {
    const [s] = stays([ev(1, 10, 'exit', '09:00')])
    expect(s).toMatchObject({ beforePeriod: true, complete: false, start: FROM.toISOString(), end: at('09:00'), durationMs: 60 * MIN })
  })

  it('turns an enter still open into a stillInside stay up to the end of the period', () => {
    const [s] = stays([ev(1, 10, 'enter', '16:00')])
    expect(s).toMatchObject({ end: null, stillInside: true, complete: false, durationMs: 120 * MIN })
  })

  it('ends an open stay at now when the period ends in the future', () => {
    const now = new Date('2026-03-02T12:00:00Z').getTime()
    const [s] = stays([ev(1, 10, 'enter', '11:00')], new Date('2026-03-03T00:00:00Z'), now)
    expect(s).toMatchObject({ stillInside: true, durationMs: 60 * MIN })
  })

  it('lets a second enter overwrite the first', () => {
    const out = stays([ev(1, 10, 'enter', '09:00'), ev(1, 10, 'enter', '09:30'), ev(1, 10, 'exit', '10:00')])
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ start: at('09:30'), durationMs: 30 * MIN, complete: true })
  })

  it('pairs a zero-length visit when the enter comes first', () => {
    const [s] = stays(iv(1, 10, '09:00', '09:00'))
    expect(s).toMatchObject({ complete: true, durationMs: 0 })
  })

  it('drops an exit with no open enter after a closed visit, like the server', () => {
    const out = stays([ev(1, 10, 'enter', '09:00'), ev(1, 10, 'exit', '09:30'), ev(1, 10, 'exit', '10:00')])
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ complete: true, start: at('09:00'), end: at('09:30') })
  })

  it('keeps only the first of two orphan exits, as a beforePeriod stay ending at it', () => {
    const out = stays([ev(1, 10, 'exit', '09:00'), ev(1, 10, 'exit', '10:00')])
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ beforePeriod: true, complete: false, start: FROM.toISOString(), end: at('09:00') })
  })

  it('only the first event of a unit and geofence can be a beforePeriod exit', () => {
    const out = stays([ev(1, 10, 'enter', '09:00'), ev(1, 10, 'enter', '09:10'), ev(1, 10, 'exit', '09:30'), ev(1, 10, 'exit', '09:40')])
    expect(out.map((s) => s.beforePeriod)).toEqual([false])
  })

  it('keeps units and geofences apart', () => {
    const out = stays(flat([ev(1, 10, 'enter', '09:00')], [ev(2, 10, 'exit', '09:10')], [ev(1, 20, 'exit', '09:20')]))
    expect(out.map((s) => [s.unitId, s.geofenceId, s.complete])).toEqual([
      [1, 20, false],
      [2, 10, false],
      [1, 10, false],
    ])
  })

  it('drops events outside the period', () => {
    const before = { ...ev(1, 10, 'enter', '07:00') }
    const after = { ...ev(1, 10, 'exit', '19:00'), time: '2026-03-02T19:00:00Z' }
    const out = stays([before, ...iv(1, 20, '09:00', '10:00'), after])
    expect(out.map((s) => s.geofenceId)).toEqual([20])
  })

  it('ignores events that are not geofence enters or exits', () => {
    expect(stays([{ ...ev(1, 10, 'enter', '09:00'), type: 'ignitionOn' }, { ...ev(1, 10, 'enter', '09:00'), geofenceId: null }])).toEqual([])
  })

  it('never returns a negative duration', () => {
    const [s] = stays([ev(1, 10, 'enter', '17:59')], TO, new Date('2026-03-02T09:00:00Z').getTime())
    expect(s.durationMs).toBe(0)
  })

  it('complete stays equal the server report for the same events', () => {
    const events = flat(
      [ev(1, 10, 'exit', '08:30')], // sin entrada: el servidor la descarta
      iv(1, 10, '09:00', '10:00'),
      [ev(1, 20, 'enter', '09:10'), ev(1, 20, 'enter', '09:40'), ev(1, 20, 'exit', '10:20')], // doble entrada
      iv(2, 10, '09:05', '09:50'),
      [ev(2, 20, 'enter', '16:00')], // abierta al final: el servidor no la emite
      [ev(3, 10, 'exit', '12:00'), ev(3, 10, 'enter', '13:00'), ev(3, 10, 'exit', '14:00')],
    )
    const out = stays(events)
    expect(complete(out)).toEqual(serverIntervals(events))
    expect(out.filter((s) => !s.complete).map((s) => [s.unitId, s.geofenceId, s.beforePeriod, s.stillInside])).toEqual(
      expect.arrayContaining([
        [1, 10, true, false],
        [2, 20, false, true],
        [3, 10, true, false],
      ]),
    )
  })
})

describe('totalsByGeofence', () => {
  it('counts visits, distinct units and time, from the most visited geofence', () => {
    const totals = totalsByGeofence(
      stays(
        flat(
          iv(1, 10, '09:00', '10:00'),
          iv(2, 10, '09:00', '09:30'),
          iv(1, 10, '11:00', '11:10'),
          iv(1, 20, '12:00', '13:00'),
        ),
      ),
    )
    expect(totals).toEqual([
      { geofenceId: 10, visits: 3, units: 2, durationMs: 100 * MIN, partial: false },
      { geofenceId: 20, visits: 1, units: 1, durationMs: 60 * MIN, partial: false },
    ])
  })

  it('flags a geofence whose total includes an edge stay as partial', () => {
    const [a, b] = totalsByGeofence(stays(flat(iv(1, 10, '09:00', '10:00'), [ev(2, 10, 'enter', '17:00')], iv(1, 20, '12:00', '13:00'))))
    expect([a.geofenceId, a.partial, b.partial]).toEqual([10, true, false])
  })
})

describe('toUnitStays', () => {
  it('computes travel between stays as time outside every geofence', () => {
    const u = unit(flat(iv(1, 10, '09:00', '10:00'), iv(1, 20, '10:45', '11:00')))
    expect(u.stays.map((s) => s.gapMs)).toEqual([null, 45 * MIN])
    expect(u.totals).toEqual({ entries: 2, insideMs: 75 * MIN, gapMs: 45 * MIN })
  })

  it('does not count travel while inside a nested geofence', () => {
    const u = unit(
      flat(
        iv(1, 1, '09:00', '10:30'), // Ciudad
        iv(1, 2, '09:30', '10:00'), // Depósito, dentro de Ciudad
        iv(1, 2, '11:00', '11:30'),
      ),
    )
    expect(u.stays.map((s) => s.gapMs)).toEqual([null, null, 30 * MIN])
    expect(u.totals.gapMs).toBe(30 * MIN)
  })

  it('counts time inside as the union of overlapping stays', () => {
    const u = unit(flat(iv(1, 1, '09:00', '10:30'), iv(1, 2, '09:30', '10:00')))
    expect(u.totals.insideMs).toBe(90 * MIN)
    expect(u.totals.entries).toBe(2)
  })

  it('handles overlapping non-nested geofences', () => {
    const u = unit(flat(iv(1, 1, '09:00', '10:00'), iv(1, 2, '09:30', '10:30'), iv(1, 3, '11:00', '11:30')))
    expect(u.stays.map((s) => s.gapMs)).toEqual([null, null, 30 * MIN])
    expect(u.totals).toEqual({ entries: 3, insideMs: 120 * MIN, gapMs: 30 * MIN })
  })

  it('a short visit dropped by minStay does not inflate the next gap', () => {
    const u = unit(flat(iv(1, 10, '09:00', '10:00'), iv(1, 20, '10:10', '10:11'), iv(1, 30, '10:40', '11:00')), 2 * MIN)
    expect(u.stays.map((s) => s.geofenceId)).toEqual([10, 30])
    // el hueco se mide desde la salida de la visita corta (aunque no se muestre), no desde la 10
    expect(u.stays[1].gapMs).toBe(29 * MIN)
    expect(u.totals).toEqual({ entries: 2, insideMs: 80 * MIN, gapMs: 29 * MIN })
  })

  it('keeps short stays when minStay is 0', () => {
    expect(unit(iv(1, 10, '09:00', '09:01')).stays).toHaveLength(1)
  })

  it('keeps the gap of a stay whose earlier neighbour is dropped by minStay', () => {
    const u = unit(flat(iv(1, 10, '09:00', '09:01'), iv(1, 20, '10:00', '11:00')), 2 * MIN)
    expect(u.stays[0]).toMatchObject({ geofenceId: 20, gapMs: 59 * MIN })
  })

  it('anchors a gap on an orphan exit, with or without the complete-only filter', () => {
    const events = flat([ev(1, 10, 'exit', '09:00')], iv(1, 20, '10:00', '11:00'))
    const all = unit(events)
    const complete = toUnitStays(stays(events), FROM, TO, { minStayMs: 0, onlyComplete: true, now: NOW })[0]
    expect(all.stays.map((s) => s.gapMs)).toEqual([null, 60 * MIN])
    expect(complete.stays.map((s) => [s.geofenceId, s.gapMs])).toEqual([[20, 60 * MIN]])
    expect(complete.totals.gapMs).toBe(60 * MIN)
  })

  it('reports no gap total (null, not zero) when no shown stay has a previous one', () => {
    expect(unit(iv(1, 10, '09:00', '10:00')).totals.gapMs).toBeNull()
  })

  it('never filters an edge stay by minStay', () => {
    const u = unit(flat(iv(1, 10, '07:00', '08:01'), iv(1, 20, '08:30', '09:00'), iv(1, 30, '17:59', null)), 2 * MIN)
    expect(u.stays.map((s) => s.geofenceId)).toEqual([10, 20, 30])
    // el traslado cuenta desde el fin de la estadía recortada; la que viene de antes no tiene traslado
    expect(u.stays.map((s) => s.gapMs)).toEqual([null, 29 * MIN, 539 * MIN])
    expect(u.stays[0]).toMatchObject({ beforePeriod: true, durationMs: MIN })
  })

  it('does not count a beforePeriod stay as an entry', () => {
    const u = unit(flat(iv(1, 10, '07:00', '09:00'), iv(1, 20, '09:20', '10:00')))
    expect(u.totals.entries).toBe(1)
    expect(u.stays[1].gapMs).toBe(20 * MIN)
  })

  it('isolates units from each other and sorts them by id', () => {
    const [a, b] = toUnitStays(
      stays(flat(iv(2, 10, '09:00', '10:00'), iv(1, 10, '09:10', '09:20'), iv(1, 20, '09:50', '10:30'))),
      FROM,
      TO,
      { minStayMs: 0, now: NOW },
    )
    expect([a.unitId, b.unitId]).toEqual([1, 2])
    expect(a.stays[1].gapMs).toBe(30 * MIN)
    expect(b.totals.gapMs).toBeNull()
  })

  it('handles a zero-length stay', () => {
    const u = unit(iv(1, 10, '09:00', '09:00'))
    expect(u.stays[0].durationMs).toBe(0)
    expect(u.totals.insideMs).toBe(0)
  })

  it('ends an open stay at now when the period ends in the future', () => {
    const now = new Date('2026-03-02T12:00:00Z').getTime()
    const future = new Date('2026-03-03T00:00:00Z')
    const [u] = toUnitStays(toStays(iv(1, 10, '11:00', null), FROM, future, now), FROM, future, { minStayMs: 0, now })
    expect(u.totals.insideMs).toBe(60 * MIN)
  })

  it('keeps inside + travel within the period length', () => {
    const cases = [
      flat(iv(1, 1, '09:00', '10:30'), iv(1, 2, '09:30', '10:00')),
      flat(iv(1, 1, '07:00', '09:00'), iv(1, 2, '09:20', '12:00'), iv(1, 3, '17:00', null)),
      flat(iv(1, 1, '08:00', '18:00')),
      flat(iv(1, 1, '07:00', '08:00'), iv(1, 2, '08:00', '09:00'), iv(1, 3, '09:00', null)),
    ]
    for (const list of cases) {
      const { insideMs, gapMs } = unit(list).totals
      expect(insideMs + (gapMs ?? 0)).toBeLessThanOrEqual(TO.getTime() - FROM.getTime())
    }
  })
})

describe('insideMs', () => {
  it('adds the per-unit union, so nested geofences do not count twice', () => {
    const list = stays(flat(iv(1, 1, '09:00', '10:30'), iv(1, 2, '09:30', '10:00'), iv(2, 1, '09:00', '09:30')))
    expect(insideMs(list, FROM, TO, NOW)).toBe(120 * MIN)
    // la suma por geocerca daría 150 min
    expect(totalsByGeofence(list).reduce((t, g) => t + g.durationMs, 0)).toBe(150 * MIN)
  })

  it('agrees with the per-unit totals', () => {
    const list = stays(flat(iv(1, 1, '09:00', '10:30'), iv(2, 1, '09:15', '09:45')))
    const sum = toUnitStays(list, FROM, TO, { minStayMs: 0, now: NOW }).reduce((t, u) => t + u.totals.insideMs, 0)
    expect(insideMs(list, FROM, TO, NOW)).toBe(sum)
  })
})

describe('min stay', () => {
  const list = stays(flat(iv(1, 10, '09:00', '09:01'), iv(1, 20, '10:00', '11:00'), [ev(2, 10, 'enter', '17:59')]))

  it('applyMinStay drops short complete stays but never edge stays', () => {
    expect(applyMinStay(list, 2 * MIN).map((s) => [s.unitId, s.geofenceId])).toEqual([
      [1, 20],
      [2, 10],
    ])
    expect(applyMinStay(list, 0)).toHaveLength(3)
  })

  it('defaults to showing everything, so Resumen and Por unidad agree with the chronological table', () => {
    expect(DEFAULT_MIN_STAY_MS).toBe(0)
    const kept = applyMinStay(list, DEFAULT_MIN_STAY_MS)
    const units = toUnitStays(list, FROM, TO, { minStayMs: DEFAULT_MIN_STAY_MS, now: NOW })
    expect(kept).toHaveLength(list.length)
    expect(units.reduce((n, u) => n + u.stays.length, 0)).toBe(list.length)
    expect(insideMs(kept, FROM, TO, NOW)).toBe(units.reduce((t, u) => t + u.totals.insideMs, 0))
  })

  it('Resumen and Por unidad agree for any shared min stay', () => {
    for (const min of [0, 2 * MIN, 10 * MIN]) {
      const kept = applyMinStay(list, min)
      const units = toUnitStays(list, FROM, TO, { minStayMs: min, now: NOW })
      expect(units.reduce((n, u) => n + u.stays.length, 0)).toBe(kept.length)
      expect(insideMs(kept, FROM, TO, NOW)).toBe(units.reduce((t, u) => t + u.totals.insideMs, 0))
    }
  })
})
