import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWatchdog } from './watchdog'

describe('createWatchdog', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('fires once when nothing arrives within the timeout', () => {
    const onSilence = vi.fn()
    createWatchdog(1000, onSilence).touch()
    vi.advanceTimersByTime(999)
    expect(onSilence).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onSilence).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(5000)
    expect(onSilence).toHaveBeenCalledTimes(1)
  })

  it('touch postpones the deadline', () => {
    const onSilence = vi.fn()
    const dog = createWatchdog(1000, onSilence)
    dog.touch()
    vi.advanceTimersByTime(800)
    dog.touch()
    vi.advanceTimersByTime(800)
    expect(onSilence).not.toHaveBeenCalled()
    vi.advanceTimersByTime(200)
    expect(onSilence).toHaveBeenCalledTimes(1)
  })

  it('stop cancels it', () => {
    const onSilence = vi.fn()
    const dog = createWatchdog(1000, onSilence)
    dog.touch()
    dog.stop()
    vi.advanceTimersByTime(5000)
    expect(onSilence).not.toHaveBeenCalled()
  })
})
