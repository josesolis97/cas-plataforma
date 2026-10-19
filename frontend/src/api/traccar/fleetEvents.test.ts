import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../types'
import { traccarApi } from './client'

const ids = (n: number) => Array.from({ length: n }, (_, i) => i + 1)
const from = new Date('2026-03-01T00:00:00Z')
const to = new Date('2026-03-02T00:00:00Z')

const event = (id: number, deviceId: number, eventTime: string) => ({
  id, deviceId, type: 'geofenceEnter', eventTime, positionId: 0, geofenceId: 1, attributes: {},
})

/** Deja correr las promesas pendientes sin usar timers */
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve()
}

/** fetch falso: registra pedidos; `reply` decide la respuesta (inmediata) de cada uno */
function stub(reply: (deviceIds: number[], call: number) => Response) {
  const state = { calls: 0, sizes: [] as number[] }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      const q = new URLSearchParams(path.split('?')[1])
      const deviceIds = q.getAll('deviceId').map(Number)
      const call = state.calls++
      state.sizes.push(deviceIds.length)
      return reply(deviceIds, call)
    }),
  )
  return state
}

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
const status = (code: number) => new Response('x', { status: code })

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('getFleetEvents', () => {
  it('splits units in chunks of 50 and merges the events sorted by time', async () => {
    const state = stub((deviceIds, call) => ok([event(call, deviceIds[0], `2026-03-01T0${5 - call}:00:00Z`)]))
    const events = await traccarApi.getFleetEvents(ids(120), from, to, ['geofenceEnter'])
    expect(state.sizes).toEqual([50, 50, 20])
    expect(events.map((e) => e.time)).toEqual([...events.map((e) => e.time)].sort())
    expect(events).toHaveLength(3)
  })

  it('caps the concurrent requests (deterministic, deferred responses)', async () => {
    const pending: Array<() => void> = []
    let inFlight = 0
    let maxInFlight = 0
    let calls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        calls++
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        return new Promise<Response>((resolve) => {
          pending.push(() => {
            inFlight--
            resolve(ok([]))
          })
        })
      }),
    )
    const run = traccarApi.getFleetEvents(ids(50 * 12), from, to, ['geofenceEnter'])
    await flush()
    expect(pending).toHaveLength(4)
    while (pending.length) {
      pending.shift()!()
      await flush()
    }
    await run
    expect(calls).toBe(12)
    expect(maxInFlight).toBeLessThanOrEqual(4)
    expect(maxInFlight).toBeGreaterThan(1)
  })

  it('retries a chunk once after a transient failure', async () => {
    vi.useFakeTimers()
    const state = stub((deviceIds, call) => (call === 0 ? status(503) : ok([event(call, deviceIds[0], '2026-03-01T05:00:00Z')])))
    const run = traccarApi.getFleetEvents(ids(50), from, to, ['geofenceEnter'])
    await vi.runAllTimersAsync()
    await expect(run).resolves.toHaveLength(1)
    expect(state.calls).toBe(2)
  })

  it('fails with the friendly message after two consecutive 5xx and keeps the first failure as cause', async () => {
    vi.useFakeTimers()
    const state = stub(() => status(500))
    const run = traccarApi.getFleetEvents(ids(50), from, to, ['geofenceEnter'])
    const assertion = expect(run).rejects.toMatchObject({
      message: expect.stringContaining('No se pudieron obtener los eventos. Intentá de nuevo.'),
      cause: expect.any(ApiError),
    })
    await vi.runAllTimersAsync()
    await assertion
    expect(state.calls).toBe(2)
  })

  it('does not start further chunks after a final failure', async () => {
    vi.useFakeTimers()
    const state = stub(() => status(500))
    const run = traccarApi.getFleetEvents(ids(50 * 12), from, to, ['geofenceEnter'])
    const assertion = expect(run).rejects.toThrow('No se pudieron obtener los eventos')
    await vi.runAllTimersAsync()
    await assertion
    // 4 en paralelo, cada uno con su reintento; el resto no llega a pedirse
    expect(state.calls).toBeLessThanOrEqual(8)
  })

  it('rethrows a 401 as the original ApiError without retrying', async () => {
    const state = stub(() => status(401))
    const err = await traccarApi.getFleetEvents(ids(150), from, to, ['geofenceEnter']).catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err.status).toBe(401)
    expect(state.calls).toBeLessThanOrEqual(3)
    expect(state.calls).toBeGreaterThan(0)
  })

  it('does not retry a 4xx', async () => {
    const state = stub(() => status(400))
    await expect(traccarApi.getFleetEvents(ids(50), from, to, ['geofenceEnter'])).rejects.toThrow('No se pudieron obtener')
    expect(state.calls).toBe(1)
  })

  it('asks a group in a single request with groupId and no deviceId', async () => {
    const urls: URL[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string) => {
        urls.push(new URL(path, 'http://x'))
        return ok([event(1, 1, '2026-03-01T05:00:00Z')])
      }),
    )
    const events = await traccarApi.getFleetEvents({ groupId: 7 }, from, to, ['geofenceEnter', 'geofenceExit'])
    expect(urls).toHaveLength(1)
    expect(urls[0].pathname).toBe('/api/reports/events')
    expect(urls[0].searchParams.getAll('groupId')).toEqual(['7'])
    expect(urls[0].searchParams.has('deviceId')).toBe(false)
    expect(urls[0].searchParams.getAll('type')).toEqual(['geofenceEnter', 'geofenceExit'])
    expect(events).toHaveLength(1)
  })

  it('does not call the server without units', async () => {
    const state = stub(() => ok([]))
    expect(await traccarApi.getFleetEvents([], from, to, ['geofenceEnter'])).toEqual([])
    expect(state.calls).toBe(0)
  })

  it('fails a single request without talking about batches', async () => {
    stub(() => status(400))
    const err = await traccarApi.getFleetEvents({ groupId: 7 }, from, to, ['geofenceEnter']).catch((e) => e)
    expect(err.message).toBe('No se pudieron obtener los eventos. Intentá de nuevo.')
  })
})
