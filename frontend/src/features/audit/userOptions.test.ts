import { describe, expect, it } from 'vitest'
import { userOptions } from './userOptions'

describe('userOptions', () => {
  it('starts with "all" and keeps the order, using the id as value and the label as text', () => {
    expect(userOptions([{ id: 2, label: 'Ana' }, { id: 1, label: 'Beto' }])).toEqual([
      { options: [{ value: 'all', label: 'Todos los usuarios' }, { value: '2', label: 'Ana' }, { value: '1', label: 'Beto' }] },
    ])
  })
})
