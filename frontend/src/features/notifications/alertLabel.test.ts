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
  it('builds alarm labels from the alarm list and drops unknown alarms', () => {
    expect(alertLabel(a({ type: 'alarm', alarms: ['sos', 'powerCut', 'zzz'] })).title).toBe('Alarma: SOS / pánico, Corte de alimentación')
    expect(alertLabel(a({ type: 'alarm', alarms: [] })).title).toBe('Alarma')
    expect(alertLabel(a({ type: 'alarm', alarms: ['zzz'] })).title).toBe('Alarma')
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
