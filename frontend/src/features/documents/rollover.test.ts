import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_DELAY_MS, MIN_DELAY_MS, rolloverDelay, scheduleRollover, SETTLE_MS } from './rollover'

const NOW = Date.parse('2026-10-15T18:00:00.000Z')
const at = (ms: number) => new Date(NOW + ms).toISOString()

describe('rolloverDelay', () => {
  it('waits until the instant plus a small settle margin', () => {
    expect(rolloverDelay(at(3_600_000), NOW)).toBe(3_600_000 + SETTLE_MS)
  })

  it('caps a far instant, so the timer re-arms at least once a day', () => {
    expect(rolloverDelay(at(3 * 86_400_000), NOW)).toBe(MAX_DELAY_MS)
    expect(MAX_DELAY_MS).toBe(86_400_000)
  })

  it('never fires immediately: an instant already passed (clock skew) waits the minimum, so a stale answer cannot loop', () => {
    expect(rolloverDelay(at(-5_000), NOW)).toBe(MIN_DELAY_MS)
    expect(rolloverDelay(at(0), NOW)).toBe(MIN_DELAY_MS)
  })

  it('returns null when there is no usable instant', () => {
    expect(rolloverDelay(undefined, NOW)).toBeNull()
    expect(rolloverDelay('', NOW)).toBeNull()
    expect(rolloverDelay('not a date', NOW)).toBeNull()
  })
})

describe('scheduleRollover', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })
  afterEach(() => vi.useRealTimers())

  it('fires once at the instant', () => {
    const fire = vi.fn()
    scheduleRollover(at(10 * 60_000), fire)
    vi.advanceTimersByTime(10 * 60_000 - 1)
    expect(fire).not.toHaveBeenCalled()
    vi.advanceTimersByTime(SETTLE_MS + 1)
    expect(fire).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(86_400_000)
    expect(fire).toHaveBeenCalledTimes(1)
  })

  it('does nothing and returns a safe cancel for a missing instant', () => {
    const fire = vi.fn()
    const cancel = scheduleRollover(undefined, fire)
    vi.advanceTimersByTime(2 * 86_400_000)
    expect(fire).not.toHaveBeenCalled()
    expect(() => cancel()).not.toThrow()
  })

  it('cancel clears the timer', () => {
    const fire = vi.fn()
    const cancel = scheduleRollover(at(60_000), fire)
    cancel()
    vi.advanceTimersByTime(86_400_000)
    expect(fire).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('fires at the cap for a far instant (the caller then refetches and re-arms)', () => {
    const fire = vi.fn()
    scheduleRollover(at(5 * 86_400_000), fire)
    vi.advanceTimersByTime(MAX_DELAY_MS)
    expect(fire).toHaveBeenCalledTimes(1)
  })
})
