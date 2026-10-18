import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { awaitReady, lockHoldMs, shouldPlay, unlockStep, type UnlockState } from './alertSoundLogic'

describe('unlockStep', () => {
  it('stays waiting until the blob is ready, then arms', () => {
    expect(unlockStep('waiting', 'trigger')).toEqual({ state: 'waiting', play: false, removeListeners: false })
    expect(unlockStep('waiting', 'ready')).toEqual({ state: 'armed', play: false, removeListeners: false })
  })

  it('starts one unlock on the first gesture and ignores the touchend+click pair', () => {
    const first = unlockStep('armed', 'trigger')
    expect(first).toEqual({ state: 'unlocking', play: true, removeListeners: false })
    expect(unlockStep(first.state, 'trigger')).toEqual({ state: 'unlocking', play: false, removeListeners: false })
  })

  it('removes the listeners only once play() resolved', () => {
    expect(unlockStep('unlocking', 'resolved')).toEqual({ state: 'unlocked', play: false, removeListeners: true })
  })

  it('re-arms and keeps the listeners when play() is rejected', () => {
    expect(unlockStep('unlocking', 'rejected')).toEqual({ state: 'armed', play: false, removeListeners: false })
  })

  it('does nothing once unlocked', () => {
    const s: UnlockState = 'unlocked'
    for (const e of ['trigger', 'ready', 'resolved', 'rejected'] as const) {
      expect(unlockStep(s, e)).toEqual({ state: 'unlocked', play: false, removeListeners: false })
    }
  })
})

describe('shouldPlay', () => {
  it('plays with pref on outside the throttle window', () => {
    expect(shouldPlay({ enabled: true, force: false, now: 5000, last: 1000 })).toBe(true)
  })
  it('does not play with pref off unless forced', () => {
    expect(shouldPlay({ enabled: false, force: false, now: 5000, last: 0 })).toBe(false)
    expect(shouldPlay({ enabled: false, force: true, now: 5000, last: 0 })).toBe(true)
  })
  it('throttles inside 2000 ms, even when forced', () => {
    expect(shouldPlay({ enabled: true, force: false, now: 2999, last: 1000 })).toBe(false)
    expect(shouldPlay({ enabled: true, force: true, now: 2999, last: 1000 })).toBe(false)
    expect(shouldPlay({ enabled: true, force: false, now: 3000, last: 1000 })).toBe(true)
  })
})

describe('lockHoldMs', () => {
  it('is at least 1500 and follows longer clips', () => {
    expect(lockHoldMs(0)).toBe(1500)
    expect(lockHoldMs(NaN)).toBe(1500)
    expect(lockHoldMs(580)).toBe(1500)
    expect(lockHoldMs(3200)).toBe(3200)
  })
})

describe('awaitReady', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('resolves ready when the blob arrives before the timeout', async () => {
    const p = awaitReady(new Promise<void>((r) => setTimeout(r, 500)), 2000)
    await vi.advanceTimersByTimeAsync(500)
    await expect(p).resolves.toBe('ready')
  })

  it('times out at 2 s so the caller can fall back to the beep', async () => {
    const p = awaitReady(new Promise<void>(() => undefined), 2000)
    await vi.advanceTimersByTimeAsync(2000)
    await expect(p).resolves.toBe('timeout')
  })

  it('reports failure when the preload rejects', async () => {
    await expect(awaitReady(Promise.reject(new Error('x')), 2000)).resolves.toBe('timeout')
  })
})
