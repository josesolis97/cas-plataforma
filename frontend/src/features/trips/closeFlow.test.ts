import { describe, expect, it } from 'vitest'
import { TripsError } from './errors'
import { retryAction, runRetry } from './closeFlow'

const err = (reason: string) => new TripsError(409, reason, reason)

describe('retryAction', () => {
  it('reloads the trip first when the stops changed under the close', () => {
    expect(retryAction(err('stops_changed'))).toBe('reload_then_retry')
  })

  it('retries as is for the other transient refusals', () => {
    for (const r of ['close_in_progress', 'close_busy', 'traccar_unavailable']) expect(retryAction(err(r))).toBe('retry')
  })

  it('offers nothing for definitive refusals and for unknown errors', () => {
    expect(retryAction(err('trip_closed'))).toBe('none')
    expect(retryAction(new Error('boom'))).toBe('none')
    expect(retryAction(null)).toBe('none')
  })
})

describe('runRetry', () => {
  const calls: string[] = []
  const deps = { reload: async () => void calls.push('reload'), retry: async () => void calls.push('retry') }

  it('reloads and then retries on stops_changed', async () => {
    calls.length = 0
    expect(await runRetry(err('stops_changed'), deps)).toBe(true)
    expect(calls).toEqual(['reload', 'retry'])
  })

  it('only retries on close_in_progress', async () => {
    calls.length = 0
    expect(await runRetry(err('close_in_progress'), deps)).toBe(true)
    expect(calls).toEqual(['retry'])
  })

  it('does nothing for a definitive refusal', async () => {
    calls.length = 0
    expect(await runRetry(err('trip_closed'), deps)).toBe(false)
    expect(calls).toEqual([])
  })

  it('does not retry when the reload fails', async () => {
    calls.length = 0
    const failing = { reload: async () => { throw new Error('down') }, retry: deps.retry }
    await expect(runRetry(err('stops_changed'), failing)).rejects.toThrow('down')
    expect(calls).toEqual([])
  })
})
