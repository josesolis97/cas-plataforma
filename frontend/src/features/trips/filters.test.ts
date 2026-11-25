import { describe, expect, it } from 'vitest'
import { defaultFilter, MAX_RANGE_DAYS, toQuery, validateFilter, type ListFilter } from './filters'

const closed = (from: string, to: string, deviceId: number | null = null): ListFilter => ({ status: 'closed', from, to, deviceId })

describe('defaultFilter', () => {
  it('starts on open trips with the last 7 days preloaded for the closed view', () => {
    const f = defaultFilter(new Date(2026, 10, 24, 15, 0))
    expect(f).toEqual({ status: 'open', from: '2026-11-18', to: '2026-11-24', deviceId: null })
  })
})

describe('validateFilter', () => {
  it('accepts any open filter without looking at the dates', () => {
    expect(validateFilter({ status: 'open', from: '', to: '', deviceId: null })).toBeNull()
  })

  it('requires both dates for closed trips', () => {
    expect(validateFilter(closed('', '2026-11-24'))).toMatch(/desde y hasta/)
    expect(validateFilter(closed('2026-11-01', ''))).toMatch(/desde y hasta/)
  })

  it('rejects a range that ends before it starts', () => {
    expect(validateFilter(closed('2026-11-10', '2026-11-09'))).toMatch(/anterior/)
  })

  it('allows 31 days (both ends included) and rejects 32', () => {
    expect(MAX_RANGE_DAYS).toBe(31)
    expect(validateFilter(closed('2026-10-01', '2026-10-31'))).toBeNull()
    expect(validateFilter(closed('2026-10-01', '2026-11-01'))).toMatch(/31 días/)
  })
})

describe('toQuery', () => {
  it('sends only the status for open trips', () => {
    expect(toQuery({ status: 'open', from: '2026-11-01', to: '2026-11-02', deviceId: null })).toEqual({ status: 'open' })
  })

  it('sends from at the start of the first day and to at the start of the day AFTER the last one (to is exclusive)', () => {
    const q = toQuery(closed('2026-11-01', '2026-11-03', 9))
    expect(q).toEqual({ status: 'closed', from: new Date(2026, 10, 1).toISOString(), to: new Date(2026, 10, 4).toISOString(), deviceIds: [9] })
  })

  it('leaves deviceIds out when no unit is picked', () => {
    expect(toQuery(closed('2026-11-01', '2026-11-03'))).not.toHaveProperty('deviceIds')
  })
})
