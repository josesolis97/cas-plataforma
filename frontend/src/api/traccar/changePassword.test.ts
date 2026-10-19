import { afterEach, describe, expect, it, vi } from 'vitest'
import { traccarApi } from './client'

// GET /api/session y la respuesta del POST se distinguen a propósito: el PUT debe salir del POST
const SESSION = { id: 7, name: 'Cliente', email: 'cliente@example.com', administrator: false, readonly: true, attributes: { notificationTokens: 'a' } }
const FRESH = { ...SESSION, name: 'Cliente (POST)', attributes: { notificationTokens: 'a,b', timezone: 'UTC', nested: { x: [1, 2] } }, extra: 1 }

const reply = (status: number, body?: unknown, headers: Record<string, string> = {}) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })

type Call = [string, RequestInit]
const stub = (...responses: (Response | Error)[]) => {
  const fetchMock = vi.fn()
  for (const r of responses) {
    if (r instanceof Error) fetchMock.mockRejectedValueOnce(r)
    else fetchMock.mockResolvedValueOnce(r)
  }
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock.mock.calls as Call[]
}

afterEach(() => vi.unstubAllGlobals())

describe('changePassword', () => {
  it('checks the current password, then PUTs the POST response untouched plus the new password', async () => {
    const calls = stub(reply(200, SESSION), reply(200, FRESH), reply(200, {}))
    await traccarApi.changePassword('vieja1', 'nueva123')
    expect(calls[0][0]).toBe('/api/session')
    expect(calls[0][1]?.method ?? 'GET').toBe('GET')
    expect(calls[1][0]).toBe('/api/session')
    expect(calls[1][1].method).toBe('POST')
    expect(String(calls[1][1].body)).toBe('email=cliente%40example.com&password=vieja1')
    expect(calls[2][0]).toBe('/api/users/7')
    expect(calls[2][1].method).toBe('PUT')
    expect(JSON.parse(String(calls[2][1].body))).toEqual({ ...FRESH, password: 'nueva123' })
  })

  it('maps a 401 on the check to a wrong-current-password error and writes nothing', async () => {
    const calls = stub(reply(200, SESSION), reply(401))
    await expect(traccarApi.changePassword('mala', 'nueva123')).rejects.toMatchObject({ status: 401, message: 'La contraseña actual es incorrecta' })
    expect(calls).toHaveLength(2)
  })

  it('refuses temporary sessions without touching the server again', async () => {
    const calls = stub(reply(200, { ...SESSION, temporary: true }))
    await expect(traccarApi.changePassword('x', 'nueva123')).rejects.toThrow('cuentas temporales')
    expect(calls).toHaveLength(1)
  })

  describe('two-step verification', () => {
    it('asks for the code when the check answers 401 with the TOTP header', async () => {
      const calls = stub(reply(200, SESSION), reply(401, undefined, { 'WWW-Authenticate': 'TOTP' }))
      await expect(traccarApi.changePassword('vieja1', 'nueva123')).rejects.toMatchObject({ code: 'totp_required' })
      expect(calls).toHaveLength(2)
    })

    it('retries the check with the code and continues to the PUT', async () => {
      const calls = stub(reply(200, SESSION), reply(200, FRESH), reply(200, {}))
      await traccarApi.changePassword('vieja1', 'nueva123', '123456')
      expect(new URLSearchParams(String(calls[1][1].body)).get('code')).toBe('123456')
      expect(calls[2][1].method).toBe('PUT')
    })

    it('does not send an empty code', async () => {
      const calls = stub(reply(200, SESSION), reply(200, FRESH), reply(200, {}))
      await traccarApi.changePassword('vieja1', 'nueva123', '')
      expect(new URLSearchParams(String(calls[1][1].body)).has('code')).toBe(false)
    })

    it('reports a wrong code or password when a code was sent', async () => {
      stub(reply(200, SESSION), reply(401, undefined, { 'WWW-Authenticate': 'TOTP' }))
      await expect(traccarApi.changePassword('vieja1', 'nueva123', '000000')).rejects.toMatchObject({ code: 'totp_required', message: 'El código o la contraseña actual son incorrectos' })
    })
  })

  describe('write failures after a verified password', () => {
    it.each([400, 403])('shows the retry message on a %i from the PUT', async (status) => {
      stub(reply(200, SESSION), reply(200, FRESH), reply(status))
      await expect(traccarApi.changePassword('vieja1', 'nueva123')).rejects.toMatchObject({ message: 'No se pudo guardar la contraseña. Reintentá.' })
    })

    it('keeps the generic message on a 5xx', async () => {
      stub(reply(200, SESSION), reply(200, FRESH), reply(500))
      await expect(traccarApi.changePassword('vieja1', 'nueva123')).rejects.toMatchObject({ status: 500, message: 'No pudimos completar la acción. Intentá de nuevo más tarde.' })
    })

    it('reports a network failure', async () => {
      stub(reply(200, SESSION), reply(200, FRESH), new TypeError('failed'))
      await expect(traccarApi.changePassword('vieja1', 'nueva123')).rejects.toMatchObject({ code: 'network' })
    })
  })
})
