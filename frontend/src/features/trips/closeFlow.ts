import { isRetryableError, TripsError } from './errors'

// What "Reintentar" does after a failed close. The close mutation never retries on its own (CLOSE_MUTATION_OPTIONS).

export type RetryAction = 'none' | 'retry' | 'reload_then_retry'

/** stops_changed means the plan moved while closing: the trip is reloaded before the user tries again */
export function retryAction(error: unknown): RetryAction {
  if (!isRetryableError(error)) return 'none'
  return error instanceof TripsError && error.reason === 'stops_changed' ? 'reload_then_retry' : 'retry'
}

/** Runs the retry for `error`; false when the error is not retryable. A failed reload aborts the retry. */
export async function runRetry(error: unknown, deps: { reload: () => Promise<unknown>; retry: () => Promise<unknown> }): Promise<boolean> {
  const action = retryAction(error)
  if (action === 'none') return false
  if (action === 'reload_then_retry') await deps.reload()
  await deps.retry()
  return true
}

/** The trip can be changed only while it is open and the session is allowed to write; closed trips are frozen evidence */
export const canEditTrip = (trip: { closedAt: string | null }, readonly: boolean): boolean => trip.closedAt === null && !readonly

/** The close dialog needs edit rights on top of the closing state, so a stale state never exposes it */
export const closeDialogOpen = (canEdit: boolean, closing: boolean): boolean => canEdit && closing
