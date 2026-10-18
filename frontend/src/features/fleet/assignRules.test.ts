import { describe, expect, it } from 'vitest'
import { filterUnits, HIDDEN_DRIVER, planDriverAssignment, planGroupAssignment } from './assignRules'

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

describe('planDriverAssignment', () => {
  // unidad -> conductor actual (null: sin conductor)
  const current = new Map<number, number | null>([[1, 9], [2, 4], [3, null], [4, 9]])

  it('links ticked vehicles, flagging the driver they replace', () => {
    expect(planDriverAssignment(current, 9, [1, 2, 3, 4])).toEqual({
      link: [{ unitId: 2, replaces: 4 }, { unitId: 3 }],
      unlink: [],
    })
  })

  it('unlinks unticked vehicles that had this driver', () => {
    expect(planDriverAssignment(current, 9, [1])).toEqual({ link: [], unlink: [4] })
  })

  it('is empty when nothing changed', () => {
    expect(planDriverAssignment(current, 9, [1, 4])).toEqual({ link: [], unlink: [] })
  })

  it('ignores vehicles whose driver is not known yet', () => {
    expect(planDriverAssignment(current, 9, [1, 4, 77])).toEqual({ link: [], unlink: [] })
  })

  it('never touches a vehicle whose drivers are all hidden, ticked or not', () => {
    const withHidden = new Map<number, number | null>([[1, HIDDEN_DRIVER], [2, null], [3, 9]])
    expect(planDriverAssignment(withHidden, 9, [1, 2, 3])).toEqual({ link: [{ unitId: 2 }], unlink: [] })
    expect(planDriverAssignment(withHidden, 9, [])).toEqual({ link: [], unlink: [3] })
  })
})
