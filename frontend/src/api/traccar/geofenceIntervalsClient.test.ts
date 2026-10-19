import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../types'
import { traccarApi } from './client'

const ids = (n: number) => Array.from({ length: n }, (_, i) => i + 1)
const from = new Date('2026-03-01T00:00:00Z')
const to = new Date('2026-03-02T00:00:00Z')

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

/** fetch falso: registra las URLs pedidas */
function stub(reply: (url: URL) => Response) {
  const urls: URL[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      const url = new URL(path, 'http://x')
      urls.push(url)
      return reply(url)
    }),
  )
  return urls
}

afterEach(() => vi.unstubAllGlobals())

describe('getGeofenceIntervals', () => {
  it('makes one request for a group and maps the rows, with a missing endTime as still inside', async () => {
    const urls = stub(() =>
      ok([
        { deviceId: 1, deviceName: 'A', geofenceId: 9, startTime: '2026-03-01T10:00:00.000+00:00', endTime: '2026-03-01T11:00:00.000+00:00' },
        { deviceId: 2, deviceName: 'B', geofenceId: 9, startTime: '2026-03-01T12:00:00.000+00:00' },
        { deviceId: 3, deviceName: 'C', geofenceId: 9, startTime: null, endTime: null },
      ]),
    )
    const out = await traccarApi.getGeofenceIntervals({ groupId: 4 }, from, to)
    expect(urls).toHaveLength(1)
    expect(urls[0].pathname).toBe('/api/reports/geofences')
    expect(urls[0].searchParams.getAll('groupId')).toEqual(['4'])
    expect(out).toEqual([
      { unitId: 1, geofenceId: 9, start: new Date('2026-03-01T10:00:00Z'), end: new Date('2026-03-01T11:00:00Z') },
      { unitId: 2, geofenceId: 9, start: new Date('2026-03-01T12:00:00Z'), end: null },
    ])
  })

  it('chunks units and merges the answers', async () => {
    const urls = stub((u) => {
      const [id] = u.searchParams.getAll('deviceId')
      return ok([{ deviceId: Number(id), geofenceId: 1, startTime: '2026-03-01T10:00:00Z', endTime: '2026-03-01T11:00:00Z' }])
    })
    const out = await traccarApi.getGeofenceIntervals({ unitIds: ids(120) }, from, to, 1)
    expect(urls.map((u) => u.searchParams.getAll('deviceId').length)).toEqual([50, 50, 20])
    expect(urls.every((u) => u.searchParams.get('geofenceId') === '1')).toBe(true)
    expect(out).toHaveLength(3)
  })

  it('rethrows a 401 as the original ApiError', async () => {
    stub(() => new Response('x', { status: 401 }))
    const err = await traccarApi.getGeofenceIntervals({ unitIds: ids(120) }, from, to).catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err.status).toBe(401)
  })

  it('fails with a friendly message that does not name the provider', async () => {
    stub(() => new Response('x', { status: 400 }))
    const err = await traccarApi.getGeofenceIntervals({ groupId: 4 }, from, to).catch((e) => e)
    expect(err.message).toContain('No se pudieron obtener')
    expect(err.message).not.toMatch(/traccar/i)
  })

  it('does not call the server without units', async () => {
    const urls = stub(() => ok([]))
    expect(await traccarApi.getGeofenceIntervals({ unitIds: [] }, from, to)).toEqual([])
    expect(urls).toHaveLength(0)
  })
})
