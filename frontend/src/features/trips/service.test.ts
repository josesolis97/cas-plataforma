import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api'
import { isRetryable, TripsError } from './errors'
import {
  addRemito, addStop, closeTrip, deleteRemito, deleteRemitoFile, deleteTrip, getTrip, listDeviceTrips, listGeofences, listTrips, openTrip,
  patchRemito, patchTrip, removeStop, remitoFileUrl, reorderStops, tripsQueryString, uploadRemitoFile,
} from './service'

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const stub = (res: Response) => {
  const fn = vi.fn(async (_url: string, _init?: RequestInit) => res.clone())
  vi.stubGlobal('fetch', fn)
  return fn
}
const fail = async (p: Promise<unknown>) => (await p.catch((e: unknown) => e)) as TripsError

afterEach(() => vi.unstubAllGlobals())

describe('requests', () => {
  it('lists the trips with the session cookie and a query string', async () => {
    const fn = stub(json(200, { trips: [], truncated: false }))
    await listTrips({ status: 'closed', from: '2026-11-01T00:00:00.000Z', to: '2026-11-10T00:00:00.000Z', deviceIds: [3, 4] })
    const [url, init] = fn.mock.calls[0]!
    expect(url).toBe('/docs-api/trips?status=closed&from=2026-11-01T00%3A00%3A00.000Z&to=2026-11-10T00%3A00%3A00.000Z&deviceIds=3%2C4')
    expect(init).toMatchObject({ credentials: 'same-origin', method: 'GET' })
  })

  it('does not call the service when the device filter is empty: an empty list means no devices, not all of them', async () => {
    const fn = stub(json(200, {}))
    expect(await listTrips({ status: 'open', deviceIds: [] })).toEqual({ trips: [], truncated: false })
    expect(fn).not.toHaveBeenCalled()
  })

  it('builds the query string without undefined parts', () => {
    expect(tripsQueryString({ status: 'open' })).toBe('status=open')
    expect(tripsQueryString({})).toBe('')
  })

  it('reads a device history, a trip and the geofences', async () => {
    const fn = stub(json(200, { canEdit: true, trips: [], trip: {}, geofences: [] }))
    await listDeviceTrips(7)
    await getTrip(9)
    await listGeofences()
    expect(fn.mock.calls.map((c) => c[0])).toEqual(['/docs-api/devices/7/trips', '/docs-api/trips/9', '/docs-api/geofences'])
  })

  it('opens a trip with optional start, notes and planned geofence ids', async () => {
    const fn = stub(json(201, { id: 1 }))
    await openTrip(7, { startedAt: '2026-11-24T10:00:00.000Z', notes: 'n', stops: [5, 6] })
    const [url, init] = fn.mock.calls[0]!
    expect(url).toBe('/docs-api/devices/7/trips')
    expect(init).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'application/json' } })
    expect(JSON.parse(init!.body as string)).toEqual({ startedAt: '2026-11-24T10:00:00.000Z', notes: 'n', stops: [5, 6] })
  })

  it('opens a trip with an empty JSON object when nothing is given', async () => {
    const fn = stub(json(201, { id: 1 }))
    await openTrip(7)
    expect(JSON.parse(fn.mock.calls[0]![1]!.body as string)).toEqual({})
  })

  it('patches the notes, deletes and closes a trip', async () => {
    const fn = stub(json(200, {}))
    await patchTrip(9, { notes: null })
    await closeTrip(9, '2026-11-24T12:00:00.000Z')
    await closeTrip(9)
    fn.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await deleteTrip(9)
    expect(fn.mock.calls.map((c) => [c[0], c[1]!.method])).toEqual([
      ['/docs-api/trips/9', 'PATCH'], ['/docs-api/trips/9/close', 'POST'], ['/docs-api/trips/9/close', 'POST'], ['/docs-api/trips/9', 'DELETE'],
    ])
    expect(JSON.parse(fn.mock.calls[0]![1]!.body as string)).toEqual({ notes: null })
    expect(JSON.parse(fn.mock.calls[1]![1]!.body as string)).toEqual({ endedAt: '2026-11-24T12:00:00.000Z' })
    expect(JSON.parse(fn.mock.calls[2]![1]!.body as string)).toEqual({})
  })

  it('adds, removes and reorders stops', async () => {
    const fn = stub(json(201, { stop: {}, warnings: [] }))
    await addStop(9, 55)
    fn.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await removeStop(9, 3)
    fn.mockResolvedValueOnce(json(200, { stops: [] }))
    await reorderStops(9, [3, 1, 2])
    expect(fn.mock.calls.map((c) => [c[0], c[1]!.method])).toEqual([
      ['/docs-api/trips/9/stops', 'POST'], ['/docs-api/trips/9/stops/3', 'DELETE'], ['/docs-api/trips/9/stops/order', 'PUT'],
    ])
    expect(JSON.parse(fn.mock.calls[0]![1]!.body as string)).toEqual({ geofenceId: 55 })
    expect(JSON.parse(fn.mock.calls[2]![1]!.body as string)).toEqual({ stopIds: [3, 1, 2] })
  })

  it('creates, patches (stopId null clears the link) and deletes a remito', async () => {
    const fn = stub(json(201, {}))
    await addRemito(9, { number: 'R-1', customer: 'ACME', stopId: 4, lines: [{ product: 'Leche', quantity: 2 }] })
    fn.mockResolvedValueOnce(json(200, {}))
    await patchRemito(11, { stopId: null })
    fn.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await deleteRemito(11)
    expect(fn.mock.calls.map((c) => [c[0], c[1]!.method])).toEqual([
      ['/docs-api/trips/9/remitos', 'POST'], ['/docs-api/remitos/11', 'PATCH'], ['/docs-api/remitos/11', 'DELETE'],
    ])
    expect(JSON.parse(fn.mock.calls[1]![1]!.body as string)).toEqual({ stopId: null })
  })

  it('uploads the raw file with its type and encoded name, and deletes it', async () => {
    const fn = stub(json(201, { id: 'f1' }))
    const file = new File([new Uint8Array(5)], 'remito ñ.pdf', { type: 'application/pdf' })
    await uploadRemitoFile(11, file)
    fn.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await deleteRemitoFile(11, 'f1')
    const [url, init] = fn.mock.calls[0]!
    expect(url).toBe('/docs-api/remitos/11/files')
    expect(init).toMatchObject({ method: 'POST', body: file, headers: { 'Content-Type': 'application/pdf', 'X-File-Name': encodeURIComponent('remito ñ.pdf') } })
    expect(fn.mock.calls[1]![0]).toBe('/docs-api/remitos/11/files/f1')
    expect(fn.mock.calls[1]![1]!.method).toBe('DELETE')
  })

  it('builds the authenticated file URL, inline or as download', () => {
    expect(remitoFileUrl(11, 'a b')).toBe('/docs-api/remitos/11/files/a%20b')
    expect(remitoFileUrl(11, 'f1', true)).toBe('/docs-api/remitos/11/files/f1?download=1')
  })
})

describe('error mapping', () => {
  const CASES: [number, string][] = [
    [403, 'trips_forbidden'], [403, 'readonly'], [409, 'trip_open_exists'], [409, 'trip_closed'], [409, 'close_in_progress'], [503, 'close_busy'],
    [503, 'traccar_unavailable'], [409, 'stops_changed'], [409, 'stop_duplicate'], [409, 'stop_has_remitos'], [409, 'too_many_stops'],
    [400, 'invalid_stop'], [400, 'invalid_order'], [400, 'unknown_geofence'], [409, 'too_many_files'], [413, 'file_too_large'], [415, 'unsupported_file'],
  ]

  it.each(CASES)('maps %i %s to a Spanish message and keeps the code', async (status, code) => {
    stub(json(status, { error: code }))
    const err = await fail(getTrip(1))
    expect(err).toBeInstanceOf(TripsError)
    expect(err.status).toBe(status)
    expect(err.reason).toBe(code)
    expect(err.message).toMatch(/[a-záéíóú]/i)
    expect(err.message).not.toBe(code)
    expect(err.retryable).toBe(isRetryable(code))
  })

  it('marks 409 close_in_progress, 503 close_busy, 503 traccar_unavailable and 409 stops_changed as retryable', async () => {
    for (const [status, code] of [[409, 'close_in_progress'], [503, 'close_busy'], [503, 'traccar_unavailable'], [409, 'stops_changed']] as const) {
      stub(json(status, { error: code }))
      expect((await fail(closeTrip(1))).retryable, code).toBe(true)
    }
  })

  it('maps the {errors:[{code,field}]} shape, keeping the fields and the first code', async () => {
    stub(json(422, { errors: [{ code: 'trip_too_long', field: 'endedAt' }] }))
    const err = await fail(closeTrip(1, '2026-11-24T12:00:00.000Z'))
    expect(err.reason).toBe('trip_too_long')
    expect(err.fields).toEqual([{ code: 'trip_too_long', field: 'endedAt' }])
    expect(err.message).toContain('7 días')
    expect(err.retryable).toBe(false)
  })

  it('maps a 400 with several field errors to the first one', async () => {
    stub(json(400, { errors: [{ code: 'invalid_quantity', field: 'lines[0].quantity' }, { code: 'required', field: 'number' }] }))
    const err = await fail(addRemito(1, { number: '', customer: 'x' }))
    expect(err.reason).toBe('invalid_quantity')
    expect(err.fields).toHaveLength(2)
  })

  it('maps nginx-only statuses without a body', async () => {
    stub(new Response('', { status: 413 }))
    expect((await fail(uploadRemitoFile(1, new File([], 'a.pdf', { type: 'application/pdf' })))).reason).toBe('file_too_large')
    stub(new Response('', { status: 415 }))
    expect((await fail(uploadRemitoFile(1, new File([], 'a.pdf', { type: 'application/pdf' })))).reason).toBe('unsupported_file')
  })

  it('turns 401 into an unauthorized ApiError, not a TripsError', async () => {
    stub(json(401, { error: 'unauthorized' }))
    const err = (await getTrip(1).catch((e: unknown) => e)) as ApiError
    expect(err).toBeInstanceOf(ApiError)
    expect(err).not.toBeInstanceOf(TripsError)
    expect(err.code).toBe('unauthorized')
  })

  it('reports the service as unavailable on a bare 502/503/504 or a 200 that is not JSON', async () => {
    stub(new Response('', { status: 502 }))
    expect((await fail(getTrip(1))).code).toBe('unavailable')
    stub(new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } }))
    expect((await fail(getTrip(1))).code).toBe('unavailable')
  })

  it('reports a network failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('x') }))
    const err = await fail(getTrip(1))
    expect(err.code).toBe('network')
    expect(err.status).toBe(0)
  })

  it('does not hide an unknown error behind a generic one: it keeps the status', async () => {
    stub(json(500, { error: 'internal' }))
    const err = await fail(getTrip(1))
    expect(err.status).toBe(500)
    expect(err.message).toContain('500')
  })
})
