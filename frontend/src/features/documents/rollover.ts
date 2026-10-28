// Statuses change at the Buenos Aires midnight. The server sends that instant (nextRolloverAt), so the client does
// no timezone math: it only waits for it and refetches. This is the scheduling math, kept pure and testable.

/** Margin after the instant, so the server is already on the new day when we ask */
export const SETTLE_MS = 1000
/** Floor for an instant that is already past (clock skew, stale answer), and so the minimum gap between retries */
export const MIN_DELAY_MS = 30_000
/** Cap: also keeps the delay far from the setTimeout limit; a capped timer just refetches and re-arms */
export const MAX_DELAY_MS = 24 * 60 * 60 * 1000

/**
 * Milliseconds to wait for `nextRolloverAt`, or null when there is no usable instant. A future instant waits its real
 * time plus the margin; an instant that is now or past (clock ahead, stale answer) waits the floor.
 */
export function rolloverDelay(nextRolloverAt: string | undefined, now: number): number | null {
  if (!nextRolloverAt) return null
  const at = Date.parse(nextRolloverAt)
  if (Number.isNaN(at)) return null
  const wait = at > now ? at - now + SETTLE_MS : MIN_DELAY_MS
  return Math.min(wait, MAX_DELAY_MS)
}

/**
 * Calls `fire` at the rollover instant and keeps asking: after each call it arms again for the same instant.
 * If the answer brought a new instant the caller cancels this and schedules the new one; if it did not (the refetch
 * failed, or the client clock is ahead of the server) the next attempt comes after the floor. Returns the cancel.
 */
export function scheduleRollover(nextRolloverAt: string | undefined, fire: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let cancelled = false
  const arm = () => {
    const delay = rolloverDelay(nextRolloverAt, Date.now())
    if (delay === null || cancelled) return
    timer = setTimeout(() => {
      fire()
      arm()
    }, delay)
  }
  arm()
  return () => {
    cancelled = true
    clearTimeout(timer)
  }
}
