import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { traccarApi } from './client'

// from/to are sent as UTC instants, whatever zone the browser runs in
vi.stubEnv('TZ', 'America/Argentina/Buenos_Aires')
afterAll(() => vi.unstubAllEnvs())
afterEach(() => vi.unstubAllGlobals())

describe('getRouteReport', () => {
  it('asks /api/reports/route with the device and the range in ISO UTC (+3 h from Buenos Aires)', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const from = new Date(2026, 2, 2, 23, 30)
    const to = new Date(2026, 2, 3, 0, 30)
    expect(from.toISOString()).toBe('2026-03-03T02:30:00.000Z')

    await expect(traccarApi.getRouteReport(7, from, to)).resolves.toEqual([])

    const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    const url = new URL(path, 'http://x')
    expect(url.pathname).toBe('/api/reports/route')
    expect(url.searchParams.get('deviceId')).toBe('7')
    expect(url.searchParams.get('from')).toBe('2026-03-03T02:30:00.000Z')
    expect(url.searchParams.get('to')).toBe('2026-03-03T03:30:00.000Z')
    expect((init.headers as Record<string, string>).Accept).toBe('application/json')
  })

  it('passes the abort signal to the request', async () => {
    const fetchMock = vi.fn(async () => new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    await traccarApi.getRouteReport(1, new Date(0), new Date(1000), controller.signal)
    expect((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].signal).toBe(controller.signal)
  })
})
