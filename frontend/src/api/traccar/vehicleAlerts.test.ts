import { describe, expect, it } from 'vitest'
import type { TraccarNotification } from './mappers'
import { toVehicleAlerts } from './vehicleAlerts'

const n = (over: Partial<TraccarNotification> = {}): TraccarNotification => ({
  id: 1,
  type: 'deviceOverspeed',
  always: false,
  notificators: 'web,firebase',
  attributes: {},
  ...over,
})
const none = new Set<number>()

describe('toVehicleAlerts', () => {
  it('returns [] for no notifications', () => {
    expect(toVehicleAlerts([], none, none)).toEqual([])
  })
  it('marks always:true as global, with no switch', () => {
    const [a] = toVehicleAlerts([n({ always: true })], none, none)
    expect(a).toMatchObject({ kind: 'global', appliesToAll: true, byGroup: false, linked: false })
  })
  it('app-managed always:true rules also show as global', () => {
    const [a] = toVehicleAlerts([n({ always: true, attributes: { managedBy: 'plataforma-gps' } })], none, none)
    expect(a.kind).toBe('global')
  })
  it('splits always:false into on (direct link) and off', () => {
    const r = toVehicleAlerts([n({ id: 1 }), n({ id: 2 })], new Set([1]), none)
    expect(r.map((a) => [a.id, a.kind])).toEqual([[1, 'on'], [2, 'off']])
  })
  it('shows a group link as byGroup', () => {
    const r = toVehicleAlerts([n({ id: 1 }), n({ id: 2 })], new Set([2]), new Set([1]))
    expect(r.find((a) => a.id === 1)?.kind).toBe('byGroup')
    expect(r.find((a) => a.id === 2)?.kind).toBe('on')
  })
  it('keeps byGroup even when also linked directly (a switch could not turn it off)', () => {
    const [a] = toVehicleAlerts([n({ id: 1 })], new Set([1]), new Set([1]))
    expect(a).toMatchObject({ kind: 'byGroup', byGroup: true, linked: true })
  })
  it('global wins when the rule is also linked', () => {
    const [a] = toVehicleAlerts([n({ always: true })], new Set([1]), new Set([1]))
    expect(a).toMatchObject({ kind: 'global', byGroup: false, linked: true })
  })
  it('ignores duplicate links and duplicate notifications ids once', () => {
    const r = toVehicleAlerts([n({ id: 1 }), n({ id: 1 })], new Set([1]), new Set([1]))
    expect(r).toHaveLength(1)
  })
  it('drops legacy whatsapp rules that are not always-on', () => {
    expect(toVehicleAlerts([n({ attributes: { channel: 'whatsapp' } })], none, none)).toEqual([])
    expect(toVehicleAlerts([n({ always: true, notificators: 'sms', attributes: { channel: 'whatsapp' } })], none, none)).toEqual([])
  })
  it('shows a legacy always-on web rule as global, like coversRule', () => {
    const [a] = toVehicleAlerts([n({ always: true, attributes: { channel: 'whatsapp' } })], none, none)
    expect(a.kind).toBe('global')
  })
  it('parses alarms, channels and optional ids', () => {
    const [a] = toVehicleAlerts(
      [n({ type: 'alarm', description: ' Pánico ', calendarId: 4, commandId: 0, notificators: 'web, mail', attributes: { alarms: 'sos, powerCut' } })],
      none,
      none,
    )
    expect(a).toMatchObject({ description: 'Pánico', alarms: ['sos', 'powerCut'], channels: ['web', 'mail'], calendarId: 4 })
    expect(a.commandId).toBeUndefined()
  })
  it('sorts toggleable first, then group/global, then by type and id', () => {
    const r = toVehicleAlerts(
      [n({ id: 1, always: true }), n({ id: 2, type: 'b' }), n({ id: 3, type: 'a' }), n({ id: 4, type: 'a' })],
      new Set([4]),
      new Set([2]),
    )
    expect(r.map((a) => a.id)).toEqual([3, 4, 2, 1])
  })
})
