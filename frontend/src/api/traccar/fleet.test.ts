import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApiError } from '../types'
import { traccarApi } from './client'

type Call = { path: string; method: string; body: unknown }
type Reply = { status?: number; body?: unknown }

/** fetch falso: responde por "METHOD /ruta" (sin query) o por ruta completa y registra los pedidos */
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

const fail = async (p: Promise<unknown>) => (await p.catch((e: unknown) => e)) as ApiError
const device = { id: 7, name: 'V', uniqueId: 'u', status: 'online', lastUpdate: null, positionId: 1, groupId: 2, phone: null, model: null, category: null, disabled: false, attributes: { a: 1 } }

afterEach(() => vi.unstubAllGlobals())

describe('groups', () => {
  it('creates a root group sending groupId 0', async () => {
    const calls = stub({ 'POST /api/groups': { body: { id: 5, name: 'Norte', groupId: 0, attributes: {} } } })
    expect(await traccarApi.createGroup('Norte')).toEqual({ id: 5, name: 'Norte', parentId: null })
    expect(calls[0].body).toEqual({ name: 'Norte', groupId: 0 })
  })

  it('creates a sub-group with its parent', async () => {
    const calls = stub({ 'POST /api/groups': { body: { id: 6, name: 'Sur', groupId: 5 } } })
    expect((await traccarApi.createGroup('Sur', 5)).parentId).toBe(5)
    expect(calls[0].body).toEqual({ name: 'Sur', groupId: 5 })
  })

  it('updates the name with GET-merge-PUT keeping parent and attributes', async () => {
    const group = { id: 5, name: 'Norte', groupId: 3, attributes: { k: 'v' } }
    const calls = stub({ 'GET /api/groups/5': { body: group }, 'PUT /api/groups/5': { body: { ...group, name: 'Sur' } } })
    expect((await traccarApi.updateGroup(5, { name: 'Sur' })).name).toBe('Sur')
    expect(calls[0].method).toBe('GET')
    expect(calls[1].body).toEqual({ ...group, name: 'Sur' })
  })

  it('moves a group keeping its name and maps a null parent to 0', async () => {
    const group = { id: 5, name: 'Norte', groupId: 3, attributes: { k: 'v' } }
    const calls = stub({ 'GET /api/groups/5': { body: group }, 'PUT /api/groups/5': { body: { ...group, groupId: 0 } } })
    await traccarApi.updateGroup(5, { parentId: null })
    expect(calls[1].body).toEqual({ ...group, groupId: 0 })
  })

  it('rejects moving a group into itself without writing', async () => {
    const calls = stub({ 'GET /api/groups': { body: [{ id: 5, name: 'Norte', groupId: 0 }] } })
    await expect(traccarApi.updateGroup(5, { parentId: 5 })).rejects.toThrow('No se puede mover un grupo dentro de sí mismo o de uno de sus subgrupos.')
    expect(calls.some((c) => c.method === 'PUT')).toBe(false)
  })

  it('rejects moving a group into one of its descendants without writing', async () => {
    const groups = [{ id: 5, name: 'A', groupId: 0 }, { id: 6, name: 'B', groupId: 5 }, { id: 7, name: 'C', groupId: 6 }]
    const calls = stub({ 'GET /api/groups': { body: groups } })
    await expect(traccarApi.updateGroup(5, { parentId: 7 })).rejects.toThrow('No se puede mover un grupo dentro de sí mismo o de uno de sus subgrupos.')
    expect(calls.some((c) => c.method === 'PUT')).toBe(false)
  })

  it('still moves a group to a valid parent keeping the other fields', async () => {
    const group = { id: 5, name: 'Norte', groupId: 3, attributes: { k: 'v' } }
    const calls = stub({
      'GET /api/groups': { body: [{ id: 5, name: 'Norte', groupId: 3 }, { id: 3, name: 'P', groupId: 0 }, { id: 8, name: 'Q', groupId: 0 }] },
      'GET /api/groups/5': { body: group },
      'PUT /api/groups/5': { body: { ...group, groupId: 8 } },
    })
    await traccarApi.updateGroup(5, { parentId: 8 })
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ ...group, groupId: 8 })
  })

  it('deletes a group', async () => {
    const calls = stub({ 'DELETE /api/groups/5': {} })
    await traccarApi.deleteGroup(5)
    expect(calls[0]).toMatchObject({ path: '/api/groups/5', method: 'DELETE' })
  })

  it('counts devices and child groups without sending a groupId param', async () => {
    const calls = stub({
      'GET /api/devices': { body: [device, { ...device, id: 8, groupId: 9 }, { ...device, id: 9, groupId: 2 }] },
      'GET /api/groups': { body: [{ id: 2, name: 'A', groupId: 0 }, { id: 3, name: 'B', groupId: 2 }, { id: 4, name: 'C', groupId: 9 }] },
    })
    expect(await traccarApi.getGroupUsage(2)).toEqual({ devices: 2, childGroups: 1 })
    expect(calls.map((c) => c.path).sort()).toEqual(['/api/devices', '/api/groups'])
  })

  it('passes all=true only when asked', async () => {
    const calls = stub({ 'GET /api/devices': { body: [] }, 'GET /api/groups': { body: [] } })
    await traccarApi.getGroupUsage(2, { all: true })
    expect(calls.map((c) => c.path).sort()).toEqual(['/api/devices?all=true', '/api/groups'])
  })

  it('sets the unit group from a fresh GET, changing only groupId', async () => {
    const calls = stub({ 'GET /api/devices/7': { body: device }, 'PUT /api/devices/7': { body: { ...device, groupId: 0 } } })
    const unit = await traccarApi.setUnitGroup(7, null)
    expect(calls[1].body).toEqual({ ...device, groupId: 0 })
    expect(unit.id).toBe(7)
  })

  it('uses friendly copy and never leaks the body', async () => {
    stub({ 'POST /api/groups': { status: 400, body: 'Traccar java.lang.X' } })
    const err = await fail(traccarApi.createGroup('x'))
    expect(err.message).toBe('No se pudo guardar. Puede que no tengas permiso para este cambio o que los datos no sean válidos.')
    stub({ 'DELETE /api/groups/5': { status: 404 } })
    expect((await fail(traccarApi.deleteGroup(5))).message).toBe('Este elemento ya no existe. Actualizá la pantalla.')
  })
})

describe('drivers', () => {
  const driver = { id: 3, name: 'Ana', uniqueId: 'drv-x', attributes: { managedBy: 'plataforma-gps' } }

  it('lists drivers', async () => {
    stub({ 'GET /api/drivers': { body: [driver] } })
    expect(await traccarApi.getDrivers()).toEqual([{ id: 3, name: 'Ana' }])
  })

  it('creates a driver with a generated uniqueId and managedBy', async () => {
    const calls = stub({ 'POST /api/drivers': { body: driver } })
    await traccarApi.createDriver('Ana')
    expect(calls[0].body).toMatchObject({ name: 'Ana', attributes: { managedBy: 'plataforma-gps' } })
    expect((calls[0].body as { uniqueId: string }).uniqueId).toMatch(/^drv-/)
  })

  it('renames with GET-merge-PUT keeping uniqueId', async () => {
    const calls = stub({ 'GET /api/drivers/3': { body: driver }, 'PUT /api/drivers/3': { body: { ...driver, name: 'Bea' } } })
    expect((await traccarApi.renameDriver(3, 'Bea')).name).toBe('Bea')
    expect(calls[1].body).toEqual({ ...driver, name: 'Bea' })
  })

  it('deletes a driver', async () => {
    const calls = stub({ 'DELETE /api/drivers/3': {} })
    await traccarApi.deleteDriver(3)
    expect(calls[0].method).toBe('DELETE')
  })

  it('reads the linked driver ids of a unit', async () => {
    const calls = stub({ 'GET /api/drivers': { body: [driver, { ...driver, id: 4 }] } })
    expect(await traccarApi.getUnitDriverIds(7)).toEqual([3, 4])
    expect(calls[0].path).toBe('/api/drivers?deviceId=7')
  })

  it('changes the driver: fresh GET, sequential unlinks, then link', async () => {
    const calls = stub({
      'GET /api/drivers': { body: [{ ...driver, id: 1 }, { ...driver, id: 2 }] },
      'DELETE /api/permissions': {},
      'POST /api/permissions': {},
    })
    await traccarApi.setUnitDriver(7, 9)
    expect(calls.map((c) => [c.method, c.path, c.body])).toEqual([
      ['GET', '/api/drivers?deviceId=7', undefined],
      ['DELETE', '/api/permissions', { deviceId: 7, driverId: 1 }],
      ['DELETE', '/api/permissions', { deviceId: 7, driverId: 2 }],
      ['POST', '/api/permissions', { deviceId: 7, driverId: 9 }],
    ])
  })

  it('unlinks only the given driver with a single DELETE', async () => {
    const calls = stub({ 'DELETE /api/permissions': {} })
    await traccarApi.unlinkUnitDriver(7, 3)
    expect(calls.map((c) => [c.method, c.path, c.body])).toEqual([['DELETE', '/api/permissions', { deviceId: 7, driverId: 3 }]])
  })

  it('uses permissions copy on a rejected unlink', async () => {
    stub({ 'DELETE /api/permissions': { status: 400, body: 'Traccar SecurityException' } })
    expect((await fail(traccarApi.unlinkUnitDriver(7, 3))).message).toBe('No tenés permiso para hacer este cambio.')
  })

  it('stops and sends no link when an unlink fails', async () => {
    const calls = stub({
      'GET /api/drivers': { body: [{ ...driver, id: 1 }] },
      'DELETE /api/permissions': { status: 500, body: 'Traccar boom' },
      'POST /api/permissions': {},
    })
    const err = await fail(traccarApi.setUnitDriver(7, 9))
    expect(err.message).toBe('No pudimos completar la acción. Intentá de nuevo más tarde.')
    expect(calls.map((c) => c.method)).toEqual(['GET', 'DELETE'])
  })

  it('sends nothing when already linked to the target', async () => {
    const calls = stub({ 'GET /api/drivers': { body: [driver] } })
    await traccarApi.setUnitDriver(7, 3)
    expect(calls).toHaveLength(1)
  })

  it('uses permissions copy on a rejected link', async () => {
    stub({ 'GET /api/drivers': { body: [] }, 'POST /api/permissions': { status: 400, body: 'Traccar SecurityException' } })
    expect((await fail(traccarApi.setUnitDriver(7, 9))).message).toBe('No tenés permiso para hacer este cambio.')
  })
})

describe('global alert coverage', () => {
  const notif = (id: number, over: Record<string, unknown> = {}) => ({ id, type: 'deviceOverspeed', always: true, notificators: 'web', attributes: {}, ...over })
  const rule = { key: 'overspeed', type: 'deviceOverspeed' }

  it('reads off with an overlap flag when only an admin always:false rule exists', async () => {
    stub({ 'GET /api/notifications': { body: [notif(1, { always: false })] } })
    expect(await traccarApi.getWebAlerts([rule])).toEqual([
      { key: 'overspeed', type: 'deviceOverspeed', enabled: false, managed: false, push: false, mayOverlap: true },
    ])
  })

  it('setWebAlert(false) deletes only app-managed always:true rules', async () => {
    const managed = { managedBy: 'plataforma-gps', alertKey: 'overspeed' }
    const calls = stub({
      'GET /api/notifications': { body: [notif(1, { always: false }), notif(2, { attributes: managed }), notif(3)] },
      'DELETE /api/notifications/2': {},
    })
    await traccarApi.setWebAlert(rule, false)
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual(['/api/notifications/2'])
  })
})
