import { describe, expect, it } from 'vitest'
import type { UnitEvent } from '@/api'
import { floorToMinute, historyUrl, lastEvents, windowAt } from './recentEvents'

const ev = (id: number, type: string, time: string): UnitEvent => ({
  id,
  unitId: 1,
  type,
  time,
  positionId: null,
  geofenceId: null,
  media: null,
  attributes: {},
})

describe('lastEvents', () => {
  const opts = { limit: 10, exclude: ['media', 'commandResult'] }

  it('sorts by time descending', () => {
    const out = lastEvents(
      [ev(1, 'ignitionOn', '2026-01-01T10:00:00Z'), ev(2, 'ignitionOff', '2026-01-01T12:00:00Z')],
      opts,
    )
    expect(out.map((e) => e.id)).toEqual([2, 1])
  })

  it('drops excluded types', () => {
    const out = lastEvents(
      [ev(1, 'media', '2026-01-01T10:00:00Z'), ev(2, 'commandResult', '2026-01-01T11:00:00Z'), ev(3, 'alarm', '2026-01-01T09:00:00Z')],
      opts,
    )
    expect(out.map((e) => e.id)).toEqual([3])
  })

  it('applies the limit after filtering', () => {
    const events = Array.from({ length: 15 }, (_, i) => ev(i, 'alarm', `2026-01-01T10:${String(i).padStart(2, '0')}:00Z`))
    const out = lastEvents(events, { limit: 3, exclude: [] })
    expect(out.map((e) => e.id)).toEqual([14, 13, 12])
  })

  it('returns [] for empty input and does not mutate it', () => {
    expect(lastEvents([], opts)).toEqual([])
    const input = [ev(1, 'a', '2026-01-01T10:00:00Z'), ev(2, 'b', '2026-01-01T11:00:00Z')]
    lastEvents(input, opts)
    expect(input.map((e) => e.id)).toEqual([1, 2])
  })
})

describe('floorToMinute', () => {
  it('zeroes seconds and milliseconds', () => {
    const d = floorToMinute(new Date('2026-01-01T10:20:45.678Z'))
    expect(d.toISOString()).toBe('2026-01-01T10:20:00.000Z')
  })
})

describe('historyUrl', () => {
  it('builds the history link with local YYYY-MM-DDTHH:mm bounds', () => {
    const from = new Date(2026, 0, 1, 10, 5)
    const to = new Date(2026, 0, 2, 10, 5)
    expect(historyUrl(7, from, to)).toBe('/history?unit=7&from=2026-01-01T10%3A05&to=2026-01-02T10%3A05')
  })
})

describe('windowAt', () => {
  it('spans 24h ending at the minute-floored now', () => {
    const { from, to } = windowAt(new Date('2026-01-02T10:20:45Z'))
    expect(to.toISOString()).toBe('2026-01-02T10:20:00.000Z')
    expect(from.toISOString()).toBe('2026-01-01T10:20:00.000Z')
  })
})
