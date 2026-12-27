import { describe, expect, it } from 'vitest'
import { MANAGED_BY } from './coverage'
import { isIdleNotification, newIdleNotification, planGroupIdle } from './idle'
import { parseIdleMinutes, toGroup, type TraccarNotification } from './mappers'

const n = (id: number, over: Partial<TraccarNotification> = {}): TraccarNotification => ({
  id,
  type: 'alarm',
  always: false,
  notificators: 'web,firebase',
  attributes: { alarms: 'idle' },
  ...over,
})
const managed = (id: number) => n(id, { attributes: { managedBy: MANAGED_BY, alertKey: 'idle', alarms: 'idle' } })

describe('isIdleNotification', () => {
  it('needs an alarm for units or groups that names idle', () => {
    expect(isIdleNotification(n(1))).toBe(true)
    expect(isIdleNotification(n(2, { attributes: { alarms: 'sos,idle' } }))).toBe(true)
    expect(isIdleNotification(n(3, { always: true }))).toBe(false)
    expect(isIdleNotification(n(4, { attributes: { alarms: 'sos' } }))).toBe(false)
    // Lista vacía = todas las alarmas: no es un aviso de ralentí y no se toca
    expect(isIdleNotification(n(5, { attributes: {} }))).toBe(false)
    expect(isIdleNotification(n(6, { type: 'deviceOverspeed' }))).toBe(false)
  })
})

describe('planGroupIdle', () => {
  it('keeps an idle alert already linked to the group (no duplicate push)', () => {
    expect(planGroupIdle([n(141)], [n(141)], 10)).toEqual({ kind: 'keep' })
  })

  it("links the user's existing idle alert, preferring the platform one", () => {
    expect(planGroupIdle([], [n(7), managed(8)], 10)).toEqual({ kind: 'link', notificationId: 8 })
    expect(planGroupIdle([], [n(7)], 10)).toEqual({ kind: 'link', notificationId: 7 })
  })

  it('creates the platform alert when the user has none', () => {
    expect(planGroupIdle([n(9, { attributes: { alarms: 'sos' } })], [], 15)).toEqual({ kind: 'create' })
    expect(newIdleNotification('web,firebase')).toEqual({
      type: 'alarm',
      always: false,
      notificators: 'web,firebase',
      attributes: { managedBy: MANAGED_BY, alertKey: 'idle', alarms: 'idle' },
    })
  })

  it('on disable unlinks only the idle alerts of the group', () => {
    const linked = [n(141), n(9, { attributes: { alarms: 'sos' } }), managed(8)]
    expect(planGroupIdle(linked, [], null)).toEqual({ kind: 'unlink', notificationIds: [141, 8] })
    expect(planGroupIdle([], [], null)).toEqual({ kind: 'unlink', notificationIds: [] })
  })
})

describe('mappers', () => {
  it('reads the group idle minutes, ignoring invalid values', () => {
    expect(parseIdleMinutes(10)).toBe(10)
    expect(parseIdleMinutes('15')).toBe(15)
    expect(parseIdleMinutes(0)).toBeUndefined()
    expect(parseIdleMinutes(2.5)).toBeUndefined()
    expect(parseIdleMinutes('x')).toBeUndefined()
    expect(toGroup({ id: 96, name: 'Normed SA', groupId: 0, attributes: { ralentiMinutos: 10 } })).toEqual({ id: 96, name: 'Normed SA', parentId: null, idleMinutes: 10 })
    expect(toGroup({ id: 1, name: 'Otro', groupId: 96, attributes: {} })).toEqual({ id: 1, name: 'Otro', parentId: 96 })
  })
})
