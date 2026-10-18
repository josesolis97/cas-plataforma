import { describe, expect, it } from 'vitest'
import { filterUnits, planGroupAssignment } from './assignRules'

const u = (id: number, groupId: number | null, name = `U${id}`) => ({ id, groupId, name })

describe('planGroupAssignment', () => {
  const units = [u(1, 5), u(2, 7), u(3, null), u(4, 5)]

  it('moves ticked units that are elsewhere and remembers where they were', () => {
    expect(planGroupAssignment(units, 5, [1, 2, 3, 4])).toEqual({
      move: [{ unitId: 2, from: 7 }, { unitId: 3, from: null }],
      clear: [],
    })
  })

  it('clears unticked units that are in the group', () => {
    expect(planGroupAssignment(units, 5, [1])).toEqual({ move: [], clear: [4] })
  })

  it('is empty when nothing changed', () => {
    expect(planGroupAssignment(units, 5, [1, 4])).toEqual({ move: [], clear: [] })
  })

  it('ignores unticked units of other groups', () => {
    expect(planGroupAssignment(units, 5, [1, 4, 2]).clear).toEqual([])
  })
})

describe('planGroupAssignment against the opening snapshot', () => {
  it('never clears a unit that joined the group after the dialog opened', () => {
    const snapshot = [u(1, 5), u(4, 5)]
    expect(planGroupAssignment(snapshot, 5, [1, 4]).clear).toEqual([])
    expect(planGroupAssignment(snapshot, 5, [1]).clear).toEqual([4])
  })
})

describe('filterUnits', () => {
  const list = [u(1, null, 'Camión Álvarez'), u(2, null, 'Pickup 02')]

  it('matches ignoring accents and case', () => {
    expect(filterUnits(list, 'camion alvarez')).toEqual([list[0]])
    expect(filterUnits(list, 'ÁLVAREZ')).toEqual([list[0]])
  })

  it('returns everything for a blank query', () => {
    expect(filterUnits(list, '  ')).toEqual(list)
  })
})
