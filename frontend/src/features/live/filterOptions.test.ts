import { describe, expect, it } from 'vitest'
import { groupFilterOptions, valueFilterOptions } from './filterOptions'

describe('groupFilterOptions', () => {
  it('puts "all" first and "none" last around the groups in the given order', () => {
    expect(groupFilterOptions([[5, 'Norte'], [2, 'Sur']], 'Sin grupo')).toEqual([
      { options: [
        { value: 'all', label: 'Todos los grupos' },
        { value: '5', label: 'Norte' },
        { value: '2', label: 'Sur' },
        { value: 'none', label: 'Sin grupo' },
      ] },
    ])
  })
})

describe('valueFilterOptions', () => {
  it('shows each value with its count between the "all" and "none" options', () => {
    expect(valueFilterOptions([['FMB920', 3]], 'Todos los tipos', 'Sin reportar')).toEqual([
      { options: [
        { value: 'all', label: 'Todos los tipos' },
        { value: 'FMB920', label: 'FMB920 (3)' },
        { value: 'none', label: 'Sin reportar' },
      ] },
    ])
  })
})
