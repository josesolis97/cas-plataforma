import { describe, expect, it } from 'vitest'
import { HIDDEN_DRIVER_LABEL } from '@/features/drivers/driverRules'
import { fleetLine } from './fleetLine'

const names = new Map([
  [1, 'Norte'],
  [2, 'Norte / Camiones'],
])
const drivers = [
  { id: 5, name: 'Ana' },
  { id: 9, name: 'Beto' },
]
const base = { groupId: null, names, linkedIds: [] as number[], visibleDrivers: drivers }

describe('fleetLine', () => {
  it('shows "Sin grupo" and "Sin conductor" when nothing is assigned', () => {
    expect(fleetLine(base)).toEqual({ group: 'Sin grupo', driver: 'Sin conductor' })
  })

  it('shows the full nested group path', () => {
    expect(fleetLine({ ...base, groupId: 2 }).group).toBe('Norte / Camiones')
  })

  it('falls back to "Sin grupo" when the group id is unknown', () => {
    expect(fleetLine({ ...base, groupId: 77 }).group).toBe('Sin grupo')
  })

  it('shows the name of a visible driver', () => {
    expect(fleetLine({ ...base, linkedIds: [9] }).driver).toBe('Beto')
  })

  it('shows the hidden label when every linked driver is hidden', () => {
    expect(fleetLine({ ...base, linkedIds: [100] }).driver).toBe(HIDDEN_DRIVER_LABEL)
  })

  it('picks the lowest visible id when several are linked', () => {
    expect(fleetLine({ ...base, linkedIds: [100, 9, 5] }).driver).toBe('Ana')
  })

  it('returns null parts while the data is still loading', () => {
    expect(fleetLine({ groupId: 1, names: undefined, linkedIds: undefined, visibleDrivers: undefined })).toEqual({
      group: null,
      driver: null,
    })
  })
})
