import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  awaitReady,
  canCompeteForLock,
  isCurrent,
  lockHoldMs,
  shouldPlay,
  unlockStep,
  type UnlockState,
} from './alertSoundLogic'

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

  it('ignores ready and resolved while armed, and ready while unlocking', () => {
    expect(unlockStep('armed', 'ready')).toEqual({ state: 'armed', play: false, removeListeners: false })
    expect(unlockStep('armed', 'resolved')).toEqual({ state: 'armed', play: false, removeListeners: false })
    expect(unlockStep('unlocking', 'ready')).toEqual({ state: 'unlocking', play: false, removeListeners: false })
  })

  it('gives up on the clip for good when play() fails for a reason other than NotAllowedError', () => {
    expect(unlockStep('unlocking', 'failed')).toEqual({ state: 'broken', play: false, removeListeners: true })
    for (const e of ['trigger', 'ready', 'resolved', 'rejected', 'failed'] as const) {
      expect(unlockStep('broken', e)).toEqual({ state: 'broken', play: false, removeListeners: false })
    }
  })

  it('does nothing once unlocked', () => {
    const s: UnlockState = 'unlocked'
    for (const e of ['trigger', 'ready', 'resolved', 'rejected', 'failed'] as const) {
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
  it('throttles inside 2000 ms unless forced', () => {
    expect(shouldPlay({ enabled: true, force: false, now: 2999, last: 1000 })).toBe(false)
    expect(shouldPlay({ enabled: true, force: true, now: 2999, last: 1000 })).toBe(true)
    expect(shouldPlay({ enabled: true, force: false, now: 3000, last: 1000 })).toBe(true)
  })
})

describe('canCompeteForLock', () => {
  it('lets an unlocked tab compete, hidden or not', () => {
    expect(canCompeteForLock({ unlockState: 'unlocked', hidden: true })).toBe(true)
    expect(canCompeteForLock({ unlockState: 'unlocked', hidden: false })).toBe(true)
  })
  it('lets a visible tab compete even if still locked (the clip play() may work or the beep falls back)', () => {
    for (const unlockState of ['waiting', 'armed', 'unlocking', 'broken'] as const) {
      expect(canCompeteForLock({ unlockState, hidden: false })).toBe(true)
    }
  })
  it('keeps a hidden, not unlocked tab out so it never steals the lock', () => {
    for (const unlockState of ['waiting', 'armed', 'unlocking', 'broken'] as const) {
      expect(canCompeteForLock({ unlockState, hidden: true })).toBe(false)
    }
  })
})

describe('isCurrent', () => {
  it('accepts the same generation', () => {
    expect(isCurrent(2, 2)).toBe(true)
  })
  it('rejects a stale resolve, reject or finally after a remount', () => {
    expect(isCurrent(1, 2)).toBe(false)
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
