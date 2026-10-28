import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api'
import { fetchGeofenceConfigs, saveGeofenceConfig, WaitsError } from './service'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const stub = (res: Response) => {
  const fn = vi.fn(async (_url: string, _init?: RequestInit) => res)
  vi.stubGlobal('fetch', fn)
  return fn
}
const fail = async (p: Promise<unknown>) => (await p.catch((e: unknown) => e)) as WaitsError

afterEach(() => vi.unstubAllGlobals())

describe('requests', () => {
  it('reads the geofence configs with the session cookie', async () => {
    const body = { canEdit: true, items: [{ geofenceId: 1, controlled: true, thresholdMin: 30 }] }
    const fn = stub(json(200, body))
    expect(await fetchGeofenceConfigs()).toEqual(body)
    expect(fn.mock.calls[0]![0]).toBe('/wait-api/geofences')
    expect(fn.mock.calls[0]![1]).toMatchObject({ credentials: 'same-origin' })
  })

  it('puts the config of one geofence as JSON', async () => {
    const fn = stub(json(200, { geofenceId: 4, controlled: true, thresholdMin: 45 }))
    await saveGeofenceConfig(4, { controlled: true, thresholdMin: 45 })
    const [url, init] = fn.mock.calls[0]!
    expect(url).toBe('/wait-api/geofences/4')
    expect(init).toMatchObject({ method: 'PUT', credentials: 'same-origin' })
    expect((init!.headers as Record<string, string>)['Content-Type']).toBe('application/json')
    expect(JSON.parse(init!.body as string)).toEqual({ controlled: true, thresholdMin: 45 })
  })

  it('can switch a geofence off without a threshold', async () => {
    const fn = stub(json(200, {}))
    await saveGeofenceConfig(4, { controlled: false })
    expect(JSON.parse(fn.mock.calls[0]![1]!.body as string)).toEqual({ controlled: false })
  })
})

describe('errors', () => {
  it.each([
    ['invalid_threshold', 400, /entre 1 y 1440/],
    ['unsupported_shape', 400, /rutas/],
    ['invalid_area', 400, /no tiene un área/],
    ['readonly', 403, /solo lectura/],
    ['not_found', 404, /ya no existe/],
    ['forbidden_origin', 403, /Recargá/],
    ['traccar_unavailable', 503, /acceso/],
  ])('%s', async (code, status, text) => {
    stub(json(status, { error: code }))
    const e = await fail(saveGeofenceConfig(1, { controlled: true, thresholdMin: 5 }))
    expect(e).toBeInstanceOf(WaitsError)
    expect(e.reason).toBe(code)
    expect(e.message).toMatch(text)
  })

  it('a 401 is an unauthorized ApiError', async () => {
    stub(json(401, { error: 'unauthorized' }))
    const e = (await fetchGeofenceConfigs().catch((x: unknown) => x)) as ApiError
    expect(e.code).toBe('unauthorized')
  })

  it('an unreachable service, a proxy 502/503/404 and a non-JSON 200 are "unavailable"', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('down')
    })
    expect((await fail(fetchGeofenceConfigs())).code).toBe('network')
    for (const status of [502, 503, 504, 404]) {
      stub(new Response('<html>', { status }))
      expect((await fail(fetchGeofenceConfigs())).code).toBe('unavailable')
    }
    stub(new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html' } }))
    expect((await fail(fetchGeofenceConfigs())).code).toBe('unavailable')
  })

  it('a 200 that is not the expected shape is unavailable', async () => {
    stub(json(200, { nope: true }))
    expect((await fail(fetchGeofenceConfigs())).code).toBe('unavailable')
  })
})
