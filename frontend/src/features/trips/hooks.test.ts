import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import { ApiError } from '@/api'
import { TripsError } from './errors'
import { CLOSE_MUTATION_OPTIONS, closeFailure, invalidateTrips, tripKeys, tripOptions, tripsOptions } from './hooks'

describe('tripKeys', () => {
  it('nests every key under ["trips"] so one invalidation refreshes list, detail and history', () => {
    const keys = [tripKeys.list({ status: 'open' }), tripKeys.device(7), tripKeys.detail(9), tripKeys.geofences()]
    for (const k of keys) expect(k[0]).toBe('trips')
  })

  it('separates queries by their inputs', () => {
    expect(tripKeys.list({ status: 'open' })).not.toEqual(tripKeys.list({ status: 'closed' }))
    expect(tripKeys.detail(1)).not.toEqual(tripKeys.detail(2))
    expect(tripKeys.device(1)).not.toEqual(tripKeys.detail(1))
  })
})

describe('invalidateTrips', () => {
  it('marks every trips query stale and leaves the others alone', async () => {
    const qc = new QueryClient()
    qc.setQueryData(tripKeys.detail(1), { a: 1 })
    qc.setQueryData(tripKeys.list({ status: 'open' }), { b: 1 })
    qc.setQueryData(['documents', 'expiries'], { c: 1 })
    await invalidateTrips(qc)
    expect(qc.getQueryState(tripKeys.detail(1))?.isInvalidated).toBe(true)
    expect(qc.getQueryState(tripKeys.list({ status: 'open' }))?.isInvalidated).toBe(true)
    expect(qc.getQueryState(['documents', 'expiries'])?.isInvalidated).toBe(false)
  })
})

describe('close mutation', () => {
  it('never retries by itself: a retryable failure is surfaced and the user decides', () => {
    expect(CLOSE_MUTATION_OPTIONS.retry).toBe(false)
  })

  it('tells the UI whether a close failure can be retried, with the message to show', () => {
    expect(closeFailure(new TripsError(409, 'close_in_progress', 'Cerrando'))).toEqual({ retryable: true, message: 'Cerrando' })
    expect(closeFailure(new TripsError(503, 'close_busy', 'Ocupado'))).toEqual({ retryable: true, message: 'Ocupado' })
    expect(closeFailure(new TripsError(409, 'stops_changed', 'Cambiaron'))).toEqual({ retryable: true, message: 'Cambiaron' })
    expect(closeFailure(new TripsError(409, 'trip_closed', 'Cerrado'))).toEqual({ retryable: false, message: 'Cerrado' })
    expect(closeFailure(new ApiError(500, 'server', 'Boom'))).toEqual({ retryable: false, message: 'Boom' })
    expect(closeFailure(null)).toBeNull()
  })
})

describe('query options', () => {
  const query = (data: unknown) => ({ state: { data } }) as never

  it('useTrips refetches by interval only for open trips and keeps retry off (R-U5, S29)', () => {
    const o = tripsOptions({ status: 'open' }, true)
    expect(o.retry).toBe(false)
    expect(o.staleTime).toBe(30_000)
    const every = o.refetchInterval as (q: never) => number | false
    expect(every(query({ trips: [{ closedAt: null, stopCount: 2, stopProgress: { completed: 1, total: 2 } }] }))).toBe(60_000)
    expect(every(query({ trips: [{ closedAt: 'x', stopCount: 2, stopProgress: null }] }))).toBe(false)
  })

  it('useTrip refetches by interval only for an open trip and keeps retry off', () => {
    const o = tripOptions(3, true)
    expect(o.retry).toBe(false)
    expect(o.staleTime).toBe(15_000)
    const every = o.refetchInterval as (q: never) => number | false
    expect(every(query({ trip: { closedAt: null, stops: [{ id: 1 }] } }))).toBe(60_000)
    expect(every(query({ trip: { closedAt: 'x', stops: [{ id: 1 }] } }))).toBe(false)
  })
})
