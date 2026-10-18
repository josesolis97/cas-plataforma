import { describe, expect, it } from 'vitest'
import type { VehicleAlert } from '../../api/types'
import { alertRow, GLOBAL_CHIP, GROUP_CHIP, planAlertToggle, SHARED_LINK_HINT, unitAlertsEnabled, unitAlertsKey, unitAlertsEmpty } from './unitAlertsLogic'

const a = (kind: VehicleAlert['kind']): VehicleAlert => ({
  id: 1, type: 't', alarms: [], channels: [], appliesToAll: kind === 'global', byGroup: kind === 'byGroup', linked: kind === 'on', kind,
})

describe('planAlertToggle', () => {
  it('links when off and wanted on', () => expect(planAlertToggle(false, true)).toBe('link'))
  it('unlinks when on and wanted off', () => expect(planAlertToggle(true, false)).toBe('unlink'))
  it('is a no-op when the server already matches (stale tab)', () => {
    expect(planAlertToggle(true, true)).toBe('noop')
    expect(planAlertToggle(false, false)).toBe('noop')
  })
})

describe('unitAlertsKey / unitAlertsEnabled', () => {
  it('includes the ancestor ids so an empty result is not cached for another chain', () => {
    expect(unitAlertsKey(5, [3, 1])).toEqual(['web-alerts', 'unit', 5, [3, 1]])
    expect(unitAlertsKey(5, [3, 1])).not.toEqual(unitAlertsKey(5, []))
  })
  it('only fetches when open and groups are loaded', () => {
    expect(unitAlertsEnabled(true, true)).toBe(true)
    expect(unitAlertsEnabled(true, false)).toBe(false)
    expect(unitAlertsEnabled(false, true)).toBe(false)
  })
})

describe('unitAlertsEmpty', () => {
  it('is empty when nothing is assignable (no on/off rows)', () => {
    expect(unitAlertsEmpty([])).toBe(true)
    expect(unitAlertsEmpty([a('global')])).toBe(true)
    expect(unitAlertsEmpty([a('byGroup')])).toBe(true)
    expect(unitAlertsEmpty([a('global'), a('byGroup')])).toBe(true)
  })
  it('is not empty with any on/off row', () => {
    expect(unitAlertsEmpty([a('off')])).toBe(false)
    expect(unitAlertsEmpty([a('on')])).toBe(false)
    expect(unitAlertsEmpty([a('global'), a('off')])).toBe(false)
  })
})

it('exposes the shared-link hint', () => {
  expect(SHARED_LINK_HINT).toBe('El cambio aplica a todos los usuarios que ven este vehículo.')
})

describe('alertRow', () => {
  const base = { id: 1, type: 't', alarms: [], channels: [], appliesToAll: false, byGroup: false, linked: false }
  it('shows chips without a switch for global and group rows, for any role', () => {
    expect(alertRow({ ...base, kind: 'global' }, true)).toEqual({ chip: GLOBAL_CHIP })
    expect(alertRow({ ...base, kind: 'byGroup' }, false)).toEqual({ chip: GROUP_CHIP })
  })
  it('shows a switch for writers and a plain state for readonly users', () => {
    expect(alertRow({ ...base, kind: 'on' }, true)).toEqual({ switch: true, on: true })
    expect(alertRow({ ...base, kind: 'off' }, true)).toEqual({ switch: true, on: false })
    expect(alertRow({ ...base, kind: 'on' }, false)).toEqual({ state: 'Activa' })
    expect(alertRow({ ...base, kind: 'off' }, false)).toEqual({ state: 'Inactiva' })
  })
})
