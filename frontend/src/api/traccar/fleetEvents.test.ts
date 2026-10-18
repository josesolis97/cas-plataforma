import { afterEach, describe, expect, it, vi } from 'vitest'
import { traccarApi } from './client'

const ids = (n: number) => Array.from({ length: n }, (_, i) => i + 1)
const from = new Date('2026-03-01T00:00:00Z')
const to = new Date('2026-03-02T00:00:00Z')

const event = (id: number, deviceId: number, eventTime: string) => ({
  id, deviceId, type: 'geofenceEnter', eventTime, positionId: 0, geofenceId: 1, attributes: {},
})

/** fetch falso con latencia: registra pedidos y cuántos corren a la vez */
function stub(reply: (deviceIds: number[], call: number) => Response | Promise<Response>) {
  const state = { calls: 0, inFlight: 0, maxInFlight: 0, sizes: [] as number[] }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      const q = new URLSearchParams(path.split('?')[1])
      const deviceIds = q.getAll('deviceId').map(Number)
      const call = state.calls++
      state.sizes.push(deviceIds.length)
      state.inFlight++
      state.maxInFlight = Math.max(state.maxInFlight, state.inFlight)
      await new Promise((r) => setTimeout(r, 5))
      state.inFlight--
      return reply(deviceIds, call)
    }),
  )
  return state
}

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

afterEach(() => vi.unstubAllGlobals())

describe('getFleetEvents', () => {
  it('splits units in chunks of 50 and merges the events sorted by time', async () => {
    const state = stub((deviceIds, call) => ok([event(call, deviceIds[0], `2026-03-01T0${5 - call}:00:00Z`)]))
    const events = await traccarApi.getFleetEvents(ids(120), from, to, ['geofenceEnter'])
    expect(state.sizes).toEqual([50, 50, 20])
    expect(events.map((e) => e.time)).toEqual([...events.map((e) => e.time)].sort())
    expect(events).toHaveLength(3)
  })

  it('caps the concurrent requests', async () => {
    const state = stub(() => ok([]))
    await traccarApi.getFleetEvents(ids(50 * 12), from, to, ['geofenceEnter'])
    expect(state.calls).toBe(12)
    expect(state.maxInFlight).toBeLessThanOrEqual(4)
    expect(state.maxInFlight).toBeGreaterThan(1)
  })

  it('rejects with a friendly error saying how many chunks failed', async () => {
    stub((_, call) => (call === 1 ? new Response('boom', { status: 500 }) : ok([])))
    await expect(traccarApi.getFleetEvents(ids(150), from, to, ['geofenceEnter'])).rejects.toThrow(
      'No se pudieron obtener los eventos de 1 de 3 lotes de unidades.',
    )
  })
})
