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

  it('waits the real delay plus the margin for a near instant, even under the minimum', () => {
    expect(rolloverDelay(at(10_000), NOW)).toBe(10_000 + SETTLE_MS)
    expect(rolloverDelay(at(1), NOW)).toBe(1 + SETTLE_MS)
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

  it('fires at the instant, not before', () => {
    const fire = vi.fn()
    scheduleRollover(at(10 * 60_000), fire)
    vi.advanceTimersByTime(10 * 60_000 - 1)
    expect(fire).not.toHaveBeenCalled()
    vi.advanceTimersByTime(SETTLE_MS + 1)
    expect(fire).toHaveBeenCalledTimes(1)
  })

  it('re-arms after firing when the same instant comes back: it keeps retrying at the minimum delay', () => {
    const fire = vi.fn()
    scheduleRollover(at(60_000), fire)
    vi.advanceTimersByTime(60_000 + SETTLE_MS)
    expect(fire).toHaveBeenCalledTimes(1)
    // The refetch failed or the clock is ahead: the instant did not change, so it asks again
    vi.advanceTimersByTime(MIN_DELAY_MS - 1)
    expect(fire).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    expect(fire).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(MIN_DELAY_MS)
    expect(fire).toHaveBeenCalledTimes(3)
  })

  it('a new instant replaces the old schedule (cancel, then schedule again)', () => {
    const fire = vi.fn()
    const cancel = scheduleRollover(at(60_000), fire)
    vi.advanceTimersByTime(60_000 + SETTLE_MS)
    expect(fire).toHaveBeenCalledTimes(1)
    cancel()
    scheduleRollover(at(60_000 + 86_400_000), fire)
    vi.advanceTimersByTime(23 * 3_600_000)
    expect(fire).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(3_600_000 + SETTLE_MS)
    expect(fire).toHaveBeenCalledTimes(2)
  })

  it('cancel also stops the re-arm loop', () => {
    const fire = vi.fn()
    const cancel = scheduleRollover(at(1000), fire)
    vi.advanceTimersByTime(1000 + SETTLE_MS)
    expect(fire).toHaveBeenCalledTimes(1)
    cancel()
    vi.advanceTimersByTime(10 * MIN_DELAY_MS)
    expect(fire).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a far instant fires at the cap and then waits the rest, not the minimum', () => {
    const fire = vi.fn()
    scheduleRollover(at(2 * 86_400_000), fire)
    vi.advanceTimersByTime(MAX_DELAY_MS)
    expect(fire).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(MIN_DELAY_MS * 2)
    expect(fire).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(MAX_DELAY_MS - MIN_DELAY_MS * 2)
    expect(fire).toHaveBeenCalledTimes(2)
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
