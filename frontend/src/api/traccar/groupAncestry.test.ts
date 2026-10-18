import { describe, expect, it } from 'vitest'
import type { Group } from '../types'
import { groupAncestry } from './groupAncestry'

const g = (id: number, parentId: number | null): Group => ({ id, name: `g${id}`, parentId })

describe('groupAncestry', () => {
  it('walks from the own group to the root', () => {
    expect(groupAncestry(3, [g(1, null), g(2, 1), g(3, 2)])).toEqual([3, 2, 1])
  })
  it('returns [] for no group or an unknown group', () => {
    expect(groupAncestry(0, [g(1, null)])).toEqual([])
    expect(groupAncestry(null, [g(1, null)])).toEqual([])
    expect(groupAncestry(9, [g(1, null)])).toEqual([])
  })
  it('stops at a missing parent', () => {
    expect(groupAncestry(2, [g(2, 7)])).toEqual([2])
  })
  it('terminates on a cycle', () => {
    expect(groupAncestry(1, [g(1, 2), g(2, 1)])).toEqual([1, 2])
    expect(groupAncestry(1, [g(1, 1)])).toEqual([1])
  })
  it('caps the depth', () => {
    const chain = Array.from({ length: 30 }, (_, i) => g(i + 1, i + 2))
    expect(groupAncestry(1, chain)).toHaveLength(10)
    expect(groupAncestry(1, chain, 3)).toEqual([1, 2, 3])
  })
})
