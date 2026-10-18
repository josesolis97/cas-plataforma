// Pure decisions behind the in-app alert sound (kept apart from the DOM so they can be tested in node)

export const THROTTLE_MS = 2000
export const MIN_LOCK_HOLD_MS = 1500
export const BLOB_WAIT_MS = 2000

export type UnlockState = 'waiting' | 'armed' | 'unlocking' | 'unlocked' | 'broken'
/** 'rejected' = NotAllowedError (no user activation yet); 'failed' = any other error (decode, unsupported) */
export type UnlockEvent = 'ready' | 'trigger' | 'resolved' | 'rejected' | 'failed'
export interface UnlockStep {
  state: UnlockState
  /** Start the muted play() that unlocks audio */
  play: boolean
  /** Detach the gesture listeners */
  removeListeners: boolean
}

/** waiting -> armed (blob ready) -> unlocking (gesture) -> unlocked, back to armed if play() is rejected (NotAllowedError), or broken (beep only) on any other error */
export function unlockStep(state: UnlockState, event: UnlockEvent): UnlockStep {
  const stay = { state, play: false, removeListeners: false }
  if (state === 'waiting' && event === 'ready') return { ...stay, state: 'armed' }
  if (state === 'armed' && event === 'trigger') return { ...stay, state: 'unlocking', play: true }
  if (state === 'unlocking' && event === 'resolved') return { ...stay, state: 'unlocked', removeListeners: true }
  if (state === 'unlocking' && event === 'rejected') return { ...stay, state: 'armed' }
  if (state === 'unlocking' && event === 'failed') return { ...stay, state: 'broken', removeListeners: true }
  return stay
}

/** force (test button / toggle preview) ignores both the pref and the throttle */
export function shouldPlay(o: { enabled: boolean; force: boolean; now: number; last: number }): boolean {
  if (o.force) return true
  if (!o.enabled) return false
  return o.now - o.last >= THROTTLE_MS
}

/** How long the single-tab lock is held: the clip length, never less than 1500 ms */
export function lockHoldMs(durationMs: number): number {
  return Number.isFinite(durationMs) ? Math.max(MIN_LOCK_HOLD_MS, durationMs) : MIN_LOCK_HOLD_MS
}

/** Wait for the preload up to timeoutMs; 'timeout' (also on failure) means fall back to the beep */
export function awaitReady(preload: Promise<unknown>, timeoutMs: number): Promise<'ready' | 'timeout'> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve('timeout'), timeoutMs)
    preload.then(
      () => {
        clearTimeout(timer)
        resolve('ready')
      },
      () => {
        clearTimeout(timer)
        resolve('timeout')
      },
    )
  })
}

/** Only a tab that can actually play may compete for the single-tab lock: unlocked, or visible */
export function canCompeteForLock(o: { unlockState: UnlockState; hidden: boolean }): boolean {
  return o.unlockState === 'unlocked' || !o.hidden
}

/** False when the async result belongs to a previous mount (generation bumped by teardown) */
export function isCurrent(gen: number, generation: number): boolean {
  return gen === generation
}
