// Statuses change at the Buenos Aires midnight. The server sends that instant (nextRolloverAt), so the client does
// no timezone math: it only waits for it and refetches. This is the scheduling math, kept pure and testable.

/** Margin after the instant, so the server is already on the new day when we ask */
export const SETTLE_MS = 1000
/** Floor: an instant that is already past (clock skew, stale answer) must not turn into a refetch loop */
export const MIN_DELAY_MS = 30_000
/** Cap: also keeps the delay far from the setTimeout limit; a capped timer just refetches and re-arms */
export const MAX_DELAY_MS = 24 * 60 * 60 * 1000

/** Milliseconds to wait for `nextRolloverAt`, or null when there is no usable instant */
export function rolloverDelay(nextRolloverAt: string | undefined, now: number): number | null {
  if (!nextRolloverAt) return null
  const at = Date.parse(nextRolloverAt)
  if (Number.isNaN(at)) return null
  return Math.min(Math.max(at - now + SETTLE_MS, MIN_DELAY_MS), MAX_DELAY_MS)
}

/** Calls `fire` once at the rollover instant; returns the function that cancels it */
export function scheduleRollover(nextRolloverAt: string | undefined, fire: () => void): () => void {
  const delay = rolloverDelay(nextRolloverAt, Date.now())
  if (delay === null) return () => {}
  const timer = setTimeout(fire, delay)
  return () => clearTimeout(timer)
}
