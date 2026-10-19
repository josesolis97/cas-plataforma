import { afterEach, describe, expect, it, vi } from 'vitest'
import { traccarApi } from './client'

const RAW = { id: 7, name: 'Cliente', email: 'cliente@example.com', administrator: false, readonly: true, attributes: { notificationTokens: 'a,b', timezone: 'UTC' }, extra: 1 }

const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

afterEach(() => vi.unstubAllGlobals())

describe('changePassword', () => {
  it('checks the current password, then PUTs the untouched raw user plus the new password', async () => {
    // La verificación devuelve el usuario crudo: ese objeto es el que se reenvía
    const fresh = { ...RAW, attributes: { ...RAW.attributes } }
    const fetchMock = vi.fn().mockResolvedValueOnce(reply(200, RAW)).mockResolvedValueOnce(reply(200, fresh)).mockResolvedValueOnce(reply(200, RAW))
    vi.stubGlobal('fetch', fetchMock)
    await traccarApi.changePassword('vieja1', 'nueva123')
    const calls = fetchMock.mock.calls as [string, RequestInit][]
    expect(calls[0][0]).toBe('/api/session')
    expect(calls[0][1].method ?? 'GET').toBe('GET')
    expect(calls[1][0]).toBe('/api/session')
    expect(calls[1][1].method).toBe('POST')
    expect(String(calls[1][1].body)).toBe('email=cliente%40example.com&password=vieja1')
    expect(calls[2][0]).toBe('/api/users/7')
    expect(calls[2][1].method).toBe('PUT')
    expect(JSON.parse(String(calls[2][1].body))).toEqual({ ...fresh, password: 'nueva123' })
  })

  it('maps a 401 on the check to a wrong-current-password error and writes nothing', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(reply(200, RAW)).mockResolvedValueOnce(reply(401))
    vi.stubGlobal('fetch', fetchMock)
    await expect(traccarApi.changePassword('mala', 'nueva123')).rejects.toMatchObject({ status: 401, message: 'La contraseña actual es incorrecta' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
