import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api'
import { clearSensor, fetchAttributes, fetchLiveWaits, fetchWaitReport, fetchGeofenceConfigs, fetchSensor, saveGeofenceConfig, saveSensor, WaitsError } from './service'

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

describe('unit sensor', () => {
  it('reads the sensor of a device', async () => {
    const fn = stub(json(200, { sensor: { attributeKey: 'in1', mode: 'rising', value: false } }))
    expect(await fetchSensor(446)).toEqual({ attributeKey: 'in1', mode: 'rising', value: false })
    expect(fn.mock.calls[0]![0]).toBe('/wait-api/devices/446/sensor')
    stub(json(200, { sensor: null }))
    expect(await fetchSensor(446)).toBeNull()
  })

  it('puts the sensor as JSON with the value in its own type', async () => {
    const fn = stub(json(200, { deviceId: 446 }))
    await saveSensor(446, { attributeKey: 'in1', mode: 'rising', value: false })
    const [url, init] = fn.mock.calls[0]!
    expect(url).toBe('/wait-api/devices/446/sensor')
    expect(init).toMatchObject({ method: 'PUT', credentials: 'same-origin' })
    expect(JSON.parse(init!.body as string)).toEqual({ attributeKey: 'in1', mode: 'rising', value: false })
  })

  it('clears the sensor: DELETE and a 204 without body is a success', async () => {
    const fn = stub(new Response(null, { status: 204 }))
    await clearSensor(446)
    expect(fn.mock.calls[0]![0]).toBe('/wait-api/devices/446/sensor')
    expect(fn.mock.calls[0]![1]).toMatchObject({ method: 'DELETE' })
  })

  it('lists the attributes the unit reports', async () => {
    const body = { attributes: [{ key: 'in1', value: true, type: 'boolean' }] }
    const fn = stub(json(200, body))
    expect(await fetchAttributes(446)).toEqual(body.attributes)
    expect(fn.mock.calls[0]![0]).toBe('/wait-api/devices/446/attributes')
  })

  it('a 200 that is not the expected shape is unavailable', async () => {
    stub(json(200, { nope: 1 }))
    expect((await fail(fetchSensor(1))).code).toBe('unavailable')
    stub(json(200, { attributes: 'x' }))
    expect((await fail(fetchAttributes(1))).code).toBe('unavailable')
  })

  it.each([
    ['admin_only', 403, /administrador/],
    ['invalid_attribute_key', 400, /clave/],
    ['invalid_mode', 400, /condición/],
    ['invalid_value', 400, /valor/],
    ['not_found', 404, /unidad/],
    ['readonly', 403, /solo lectura/],
  ])('%s', async (code, status, text) => {
    stub(json(status, { error: code }))
    const e = await fail(saveSensor(1, { attributeKey: 'k', mode: 'equals', value: 1 }))
    expect(e.reason).toBe(code)
    expect(e.message).toMatch(text)
  })
})

describe('live waits', () => {
  const live = { asOf: '2026-10-28T15:00:00.000Z', detector: { enabled: true }, counts: { waiting: 1, exceeded: 0 }, items: [] }

  it('reads the live list with the session cookie', async () => {
    const fn = stub(json(200, live))
    expect(await fetchLiveWaits()).toEqual(live)
    expect(fn.mock.calls[0]![0]).toBe('/wait-api/waits/live')
    expect(fn.mock.calls[0]![1]).toMatchObject({ credentials: 'same-origin' })
  })

  it.each([[{}], [{ ...live, counts: undefined }], [{ ...live, detector: undefined }], [{ ...live, items: 'x' }], [null]])('a 200 with the wrong shape is unavailable: %j', async (body) => {
    stub(json(200, body))
    expect((await fail(fetchLiveWaits())).reason).toBe('unavailable')
  })

  it('an HTML 200 (service not deployed) is unavailable', async () => {
    stub(new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } }))
    expect((await fail(fetchLiveWaits())).reason).toBe('unavailable')
  })

  it('a 503 from the service keeps its reason and a calm message', async () => {
    stub(json(503, { error: 'traccar_unavailable' }))
    const e = await fail(fetchLiveWaits())
    expect(e.reason).toBe('traccar_unavailable')
    expect(e.message).not.toMatch(/geocerca/)
  })

  it('a 401 is an unauthorized ApiError', async () => {
    stub(json(401, { error: 'unauthorized' }))
    expect(await fail(fetchLiveWaits())).toMatchObject({ status: 401, code: 'unauthorized' })
  })
})

describe('fetchWaitReport', () => {
  const body = { truncated: false, items: [] }

  it('asks GET /wait-api/waits with the range, repeated ids and the flags only when set', async () => {
    const fn = stub(json(200, body))
    await fetchWaitReport({ from: '2026-10-01', to: '2026-10-27', deviceIds: [1, 2], geofenceId: 10, exceeded: true, sinOperacion: false })
    const url = new URL(fn.mock.calls[0]![0], 'http://x')
    expect(url.pathname).toBe('/wait-api/waits')
    expect(url.searchParams.get('from')).toBe('2026-10-01')
    expect(url.searchParams.get('to')).toBe('2026-10-27')
    expect(url.searchParams.getAll('deviceId')).toEqual(['1', '2'])
    expect(url.searchParams.get('geofenceId')).toBe('10')
    expect(url.searchParams.get('exceeded')).toBe('1')
    expect(url.searchParams.has('sinOperacion')).toBe(false)
  })

  it('sends no unit or geofence filter for "all"', async () => {
    const fn = stub(json(200, body))
    await fetchWaitReport({ from: '2026-10-01', to: '2026-10-27', deviceIds: null, geofenceId: null, exceeded: false, sinOperacion: true })
    const url = new URL(fn.mock.calls[0]![0], 'http://x')
    expect(url.searchParams.has('deviceId')).toBe(false)
    expect(url.searchParams.has('geofenceId')).toBe(false)
    expect(url.searchParams.get('sinOperacion')).toBe('1')
  })

  it('returns the rows and the truncated flag', async () => {
    stub(json(200, { truncated: true, items: [{ id: 1 }] }))
    const r = await fetchWaitReport({ from: 'a', to: 'b', deviceIds: null, geofenceId: null, exceeded: false, sinOperacion: false })
    expect(r.truncated).toBe(true)
    expect(r.items).toHaveLength(1)
  })

  it('a 200 that is not the report shape is "unavailable"', async () => {
    stub(json(200, { items: 'x' }))
    expect((await fail(fetchWaitReport({ from: 'a', to: 'b', deviceIds: null, geofenceId: null, exceeded: false, sinOperacion: false }))).reason).toBe('unavailable')
  })

  it.each([
    ['invalid_date', /fechas/i],
    ['invalid_range', /posterior/],
    ['range_too_large', /92 días/],
  ])('%s has a Spanish message', async (code, re) => {
    stub(json(400, { error: code }))
    const e = await fail(fetchWaitReport({ from: 'a', to: 'b', deviceIds: null, geofenceId: null, exceeded: false, sinOperacion: false }))
    expect(e.reason).toBe(code)
    expect(e.message).toMatch(re)
  })
})
