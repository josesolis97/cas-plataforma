import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../types'
import { request } from './request'

const stub = (status: number, body = '', headers: Record<string, string> = {}) => {
  const fetchMock = vi.fn(async () => new Response(body, { status, headers }))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}
const fail = async (p: Promise<unknown>) => (await p.catch((e: unknown) => e)) as ApiError

afterEach(() => vi.unstubAllGlobals())

describe('request friendly mode', () => {
  it('derives write from the method and never leaks the body', async () => {
    stub(400, 'Traccar java.lang.SecurityException at x.y')
    const err = await fail(request('/api/groups', { method: 'POST' }, { friendly: true }))
    expect(err.message).toBe('No se pudo guardar. Puede que no tengas permiso para este cambio o que los datos no sean válidos.')
    expect(err.message).not.toMatch(/traccar|java/i)
  })

  it('treats GET as a read', async () => {
    stub(400)
    const err = await fail(request('/api/groups', {}, { friendly: true }))
    expect(err.message).toBe('Los datos no son válidos. Revisalos e intentá de nuevo.')
  })

  it('derives permissions from the /api/permissions path', async () => {
    stub(400)
    const err = await fail(request('/api/permissions', { method: 'DELETE' }, { friendly: true }))
    expect(err.message).toBe('No tenés permiso para hacer este cambio.')
  })

  it('maps a network failure and keeps its code', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('x') }))
    const err = await fail(request('/api/groups', {}, { friendly: true }))
    expect(err.code).toBe('network')
    expect(err.message).toBe('No pudimos completar la acción. Intentá de nuevo más tarde.')
  })

  it('keeps 401 codes with friendly copy', async () => {
    stub(401)
    const a = await fail(request('/api/groups', {}, { friendly: true }))
    expect([a.code, a.message]).toEqual(['unauthorized', 'Tu sesión expiró. Iniciá sesión de nuevo.'])
    stub(401, '', { 'WWW-Authenticate': 'TOTP' })
    const b = await fail(request('/api/groups', {}, { friendly: true }))
    expect(b.code).toBe('totp_required')
  })

  it('does not treat a GET on /api/permissions as a permissions write', async () => {
    stub(400)
    const err = await fail(request('/api/permissions', {}, { friendly: true }))
    expect(err.message).toBe('Los datos no son válidos. Revisalos e intentá de nuevo.')
  })

  it.each([400, 401, 403, 404, 500, 503])('never leaks a vendor body on %i', async (status) => {
    stub(status, 'Traccar java.lang.Exception')
    const err = await fail(request('/api/groups', { method: 'PUT' }, { friendly: true }))
    expect(err.message).not.toMatch(/traccar|java/i)
  })

  it('keeps 5xx code and maps 503 as unavailable', async () => {
    stub(503)
    const err = await fail(request('/api/groups', {}, { friendly: true }))
    expect(err.code).toBe('unavailable')
    expect(err.message).toBe('No pudimos completar la acción. Intentá de nuevo más tarde.')
  })
})

describe('request without friendly (existing flows)', () => {
  it('keeps the current messages and codes', async () => {
    stub(401)
    expect(await fail(request('/api/x'))).toMatchObject({ code: 'unauthorized', message: 'Sesión no válida' })
    stub(503)
    expect(await fail(request('/api/x'))).toMatchObject({ code: 'unavailable', message: 'El servidor de rastreo no responde' })
    stub(400)
    expect(await fail(request('/api/x', { method: 'POST' }))).toMatchObject({ code: 'server', message: 'Error del servidor (400)' })
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('x') }))
    expect(await fail(request('/api/x'))).toMatchObject({ code: 'network', message: 'No se pudo conectar con el servidor' })
  })

  it('keeps 404, 500 and TOTP as before', async () => {
    stub(404)
    expect(await fail(request('/api/x'))).toMatchObject({ code: 'server', message: 'Error del servidor (404)' })
    stub(500)
    expect(await fail(request('/api/x'))).toMatchObject({ code: 'server', message: 'Error del servidor (500)' })
    stub(401, '', { 'WWW-Authenticate': 'TOTP' })
    expect(await fail(request('/api/x'))).toMatchObject({ code: 'totp_required', message: 'Sesión no válida' })
  })

  it('keeps response parsing: 204, JSON and text', async () => {
    stub(204, null as unknown as string)
    expect(await request('/api/x')).toBeUndefined()
    stub(200, '{"id":1}', { 'Content-Type': 'application/json' })
    expect(await request('/api/x')).toEqual({ id: 1 })
    stub(200, 'plain', { 'Content-Type': 'text/plain' })
    expect(await request('/api/x')).toBe('plain')
  })
})
