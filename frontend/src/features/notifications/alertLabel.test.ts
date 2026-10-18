import { describe, expect, it } from 'vitest'
import type { VehicleAlert } from '../../api/types'
import { alertLabel } from './alertLabel'

const a = (over: Partial<VehicleAlert> = {}): VehicleAlert => ({
  id: 1,
  type: 'deviceOverspeed',
  alarms: [],
  channels: ['web'],
  appliesToAll: false,
  byGroup: false,
  linked: false,
  kind: 'off',
  ...over,
})

describe('alertLabel', () => {
  it('uses the description when present', () => {
    expect(alertLabel(a({ description: ' Exceso 90 ' })).title).toBe('Exceso 90')
  })
  it('falls back to a generated label for empty or blank descriptions', () => {
    expect(alertLabel(a({ description: '' })).title).toBe('Exceso de velocidad')
    expect(alertLabel(a({ description: '   ' })).title).toBe('Exceso de velocidad')
    expect(alertLabel(a()).title).toBe('Exceso de velocidad')
  })
  it('never exposes the vendor name', () => {
    const l = alertLabel(a({ description: 'Alerta Traccar', channels: ['web', 'traccar'] }))
    expect(l.title).toBe('Exceso de velocidad')
    expect(JSON.stringify(l)).not.toMatch(/traccar/i)
  })
  it('hides the vendor name in any casing', () => {
    for (const description of ['TRACCAR', 'traccar', 'Alerta TRACCAR', 'Traccar']) {
      expect(alertLabel(a({ description })).title).toBe('Exceso de velocidad')
    }
  })
  it('never generates a label containing the vendor name', () => {
    for (const type of ['alarm', 'deviceOverspeed', 'weird', 'ignitionOn']) {
      for (const description of [undefined, 'TRACCAR', 'traccar']) {
        const l = alertLabel(a({ type, description, alarms: ['sos', 'tow', 'zzz'], channels: ['web', 'traccar'] }))
        expect(`${l.title} ${l.channels}`).not.toMatch(/traccar/i)
      }
    }
  })
  it('builds alarm labels from the alarm list and keeps unknown keys raw', () => {
    expect(alertLabel(a({ type: 'alarm', alarms: ['sos', 'powerCut', 'tow'] })).title).toBe('Alarma: SOS, Corte de alimentación, Remolque')
    expect(alertLabel(a({ type: 'alarm', alarms: ['sos', 'zzz'] })).title).toBe('Alarma: SOS, zzz')
    expect(alertLabel(a({ type: 'alarm', alarms: ['zzz'] })).title).toBe('Alarma: zzz')
  })
  it('labels an alarm rule with an empty list as all alarms', () => {
    expect(alertLabel(a({ type: 'alarm', alarms: [] })).title).toBe('Alarma: todas')
  })
  it('falls back for unknown types', () => {
    expect(alertLabel(a({ type: 'weird' })).title).toBe('Otra alerta')
  })
  it('maps channels to Spanish and omits unknown ones', () => {
    expect(alertLabel(a({ channels: ['web', 'firebase', 'mail', 'sms', 'telegram', 'x'] })).channels).toBe(
      'en la app, push, correo, SMS, Telegram',
    )
  })
})
