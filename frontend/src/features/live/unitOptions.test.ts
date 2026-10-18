import { describe, expect, it } from 'vitest'
import { buildUnitGroups } from './unitOptions'

const u = (id: number, name: string, groupId: number | null) => ({ id, name, groupId })
const units = [u(1, 'Camión 1', 20), u(2, 'Auto', null), u(3, 'Bus', 10), u(4, 'Pick', 20)]
const groupNames = new Map([[20, 'Sur'], [10, 'Norte / Centro']])
const shape = (g: ReturnType<typeof buildUnitGroups>) => g.map((x) => [x.label, x.options.map((o) => `${o.value}=${o.label}`)])

describe('buildUnitGroups', () => {
  it('keeps the old select order: groups by name, ungrouped last without header', () => {
    expect(shape(buildUnitGroups({ units, groupNames, groups: false, all: false }))).toEqual([
      ['Norte / Centro', ['3=Bus']],
      ['Sur', ['1=Camión 1', '4=Pick']],
      [undefined, ['2=Auto']],
    ])
  })

  it('adds "all" and whole-group options with their values and labels', () => {
    expect(shape(buildUnitGroups({ units, groupNames, groups: true, all: true })).slice(0, 3)).toEqual([
      [undefined, ['all=Todas las unidades']],
      ['Grupos completos (incluye subgrupos)', ['group:10=Grupo Norte / Centro', 'group:20=Grupo Sur']],
      ['Norte / Centro', ['3=Bus']],
    ])
  })

  it('lets you find units by their group name', () => {
    const sur = buildUnitGroups({ units, groupNames, groups: false, all: false })[1]
    expect(sur.options[0].keywords).toContain('Sur')
  })
})
