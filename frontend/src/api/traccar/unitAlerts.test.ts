import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApiError } from '../types'
import { traccarApi } from './client'

type Call = { path: string; method: string; body: unknown }
type Reply = { status?: number; body?: unknown }

/** Fake fetch: replies by "METHOD /path?query" first, then by "METHOD /path", and records the calls */
function stub(routes: Record<string, Reply | Reply[]>) {
  const calls: Call[] = []
  const queues = new Map<string, Reply[]>()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET'
      calls.push({ path, method, body: init.body ? JSON.parse(String(init.body)) : undefined })
      const key = [`${method} ${path}`, `${method} ${path.split('?')[0]}`].find((k) => k in routes)
      if (!key) return new Response('', { status: 404 })
      const r = routes[key]
      let reply: Reply
      if (Array.isArray(r)) {
        const q = queues.get(key) ?? [...r]
        queues.set(key, q)
        reply = q.length > 1 ? q.shift()! : q[0]
      } else reply = r
      const status = reply.status ?? (reply.body === undefined ? 204 : 200)
      return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
  return calls
}

const note = (id: number, always = false) => ({ id, type: 'deviceOverspeed', always, notificators: 'web', attributes: {} })

afterEach(() => vi.unstubAllGlobals())

describe('getUnitAlerts', () => {
  it('fetches visible, direct and one request per ancestor, then classifies', async () => {
    const calls = stub({
      'GET /api/notifications': { body: [note(1), note(2), note(3), note(4, true)] },
      'GET /api/notifications?deviceId=7': { body: [note(1)] },
      'GET /api/notifications?groupId=5': { body: [note(2)] },
      'GET /api/notifications?groupId=9': { body: [note(3)] },
    })
    const alerts = await traccarApi.getUnitAlerts(7, [5, 9])
    expect(calls.map((c) => c.path).sort()).toEqual([
      '/api/notifications',
      '/api/notifications?deviceId=7',
      '/api/notifications?groupId=5',
      '/api/notifications?groupId=9',
    ])
    expect(Object.fromEntries(alerts.map((a) => [a.id, a.kind]))).toEqual({ 1: 'on', 2: 'byGroup', 3: 'byGroup', 4: 'global' })
  })

  it('makes no group request without ancestors', async () => {
    const calls = stub({ 'GET /api/notifications': { body: [note(1)] }, 'GET /api/notifications?deviceId=7': { body: [] } })
    expect((await traccarApi.getUnitAlerts(7, []))[0].kind).toBe('off')
    expect(calls).toHaveLength(2)
  })

  it('uses friendly copy and never leaks the vendor body', async () => {
    stub({ 'GET /api/notifications': { status: 500, body: 'Traccar java.lang.NullPointerException' } })
    const e = (await traccarApi.getUnitAlerts(7, []).catch((x: unknown) => x)) as ApiError
    expect(e.message).not.toMatch(/traccar|java/i)
  })
})

describe('setUnitAlert', () => {
  const link = { deviceId: 7, notificationId: 3 }

  it('reads fresh state then links', async () => {
    const calls = stub({ 'GET /api/notifications?deviceId=7': { body: [] }, 'POST /api/permissions': {} })
    await traccarApi.setUnitAlert(7, 3, true)
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /api/notifications?deviceId=7', 'POST /api/permissions'])
    expect(calls[1].body).toEqual(link)
  })

  it('unlinks only that pair', async () => {
    const calls = stub({ 'GET /api/notifications?deviceId=7': { body: [note(3), note(4)] }, 'DELETE /api/permissions': {} })
    await traccarApi.setUnitAlert(7, 3, false)
    expect(calls[1]).toMatchObject({ method: 'DELETE', body: link })
  })

  it.each([
    [true, [note(3)]],
    [false, []],
  ])('sends no write on a stale tab (wantOn=%s)', async (wantOn, linked) => {
    const calls = stub({ 'GET /api/notifications?deviceId=7': { body: linked } })
    await traccarApi.setUnitAlert(7, 3, wantOn)
    expect(calls.every((c) => c.method === 'GET')).toBe(true)
  })

  it('never writes /api/notifications', async () => {
    const calls = stub({ 'GET /api/notifications?deviceId=7': { body: [] }, 'POST /api/permissions': {} })
    await traccarApi.setUnitAlert(7, 3, true)
    expect(calls.filter((c) => c.method !== 'GET').every((c) => c.path === '/api/permissions')).toBe(true)
  })

  it('maps a 400 on the permission write to the permissions copy', async () => {
    stub({ 'GET /api/notifications?deviceId=7': { body: [] }, 'POST /api/permissions': { status: 400, body: 'Traccar SecurityException' } })
    const e = (await traccarApi.setUnitAlert(7, 3, true).catch((x: unknown) => x)) as ApiError
    expect(e.message).toBe('No tenés permiso para hacer este cambio.')
  })
})
