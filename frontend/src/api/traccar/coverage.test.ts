import { describe, expect, it } from 'vitest'
import type { AlertRule } from '../types'
import type { TraccarNotification } from './mappers'
import { coversRule, isManaged, mayOverlap } from './coverage'

const n = (over: Partial<TraccarNotification> = {}): TraccarNotification => ({
  id: 1,
  type: 'deviceOverspeed',
  always: true,
  notificators: 'web,firebase',
  attributes: {},
  ...over,
})
const speed: AlertRule = { key: 'overspeed', type: 'deviceOverspeed' }
const sos: AlertRule = { key: 'sos', type: 'alarm', alarms: ['sos'] }

describe('coversRule', () => {
  it('counts an always:true notification of the same type', () => {
    expect(coversRule(n(), speed)).toBe(true)
  })
  it('ignores always:false notifications', () => {
    expect(coversRule(n({ always: false }), speed)).toBe(false)
  })
  it('still requires the web channel and the same type', () => {
    expect(coversRule(n({ notificators: 'mail' }), speed)).toBe(false)
    expect(coversRule(n({ type: 'ignitionOn' }), speed)).toBe(false)
  })
  it('keeps the alarm subset check for always:true', () => {
    expect(coversRule(n({ type: 'alarm', attributes: { alarms: 'sos,tow' } }), sos)).toBe(true)
    expect(coversRule(n({ type: 'alarm', attributes: { alarms: 'tow' } }), sos)).toBe(false)
  })
})

describe('mayOverlap', () => {
  it('is true for a visible always:false notification of the same type', () => {
    expect(mayOverlap(speed, [n({ always: false })])).toBe(true)
  })
  it('is false when only always:true or other types exist', () => {
    expect(mayOverlap(speed, [n(), n({ always: false, type: 'ignitionOn' })])).toBe(false)
    expect(mayOverlap(speed, [])).toBe(false)
  })
  it('ignores legacy whatsapp notifications', () => {
    expect(mayOverlap(speed, [n({ always: false, attributes: { channel: 'whatsapp' } })])).toBe(false)
  })
  it('requires the alarm lists to intersect for alarm rules', () => {
    const off = (alarms: string) => n({ type: 'alarm', always: false, attributes: { alarms } })
    expect(mayOverlap(sos, [off('sos,tow')])).toBe(true)
    expect(mayOverlap(sos, [off('tow,jamming')])).toBe(false)
  })
  it('treats an empty alarm list as every alarm', () => {
    expect(mayOverlap(sos, [n({ type: 'alarm', always: false })])).toBe(true)
  })
})

describe('legacy whatsapp notifications', () => {
  const legacy = n({ attributes: { channel: 'whatsapp' } })
  // Igual que antes de este cambio: una regla vieja always:true con aviso en la app sigue cubriendo la alerta,
  // así el interruptor global no se apaga y no se crea una segunda regla que avise dos veces
  it('keep counting as coverage when always:true with the web channel', () => {
    expect(coversRule(legacy, speed)).toBe(true)
  })
  it('do not count as a possible overlap', () => {
    expect(mayOverlap(speed, [{ ...legacy, always: false }])).toBe(false)
  })
})

describe('isManaged', () => {
  const mine = n({ attributes: { managedBy: 'plataforma-gps', alertKey: 'overspeed' } })
  it('recognizes what this platform created', () => {
    expect(isManaged(mine, speed)).toBe(true)
  })
  it('keeps ignoring legacy rules', () => {
    expect(isManaged({ ...mine, attributes: { ...mine.attributes, channel: 'whatsapp' } }, speed)).toBe(false)
  })
})
