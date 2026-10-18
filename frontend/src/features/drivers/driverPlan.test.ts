import { describe, expect, it } from 'vitest'
import { planDriverChange } from './driverPlan'

describe('planDriverChange', () => {
  it('unlinks the current driver and links the new one', () => {
    expect(planDriverChange([1], 2)).toEqual({ unlink: [1], link: 2 })
  })

  it('links without unlinking when none is linked', () => {
    expect(planDriverChange([], 2)).toEqual({ unlink: [], link: 2 })
  })

  it('clears every visible link when the target is null', () => {
    expect(planDriverChange([1, 3], null)).toEqual({ unlink: [1, 3], link: null })
  })

  it('unlinks the extra links of a legacy multi-link and keeps the target', () => {
    expect(planDriverChange([1, 2, 3], 2)).toEqual({ unlink: [1, 3], link: null })
  })

  it('is a no-op when already linked to the target only', () => {
    expect(planDriverChange([2], 2)).toEqual({ unlink: [], link: null })
  })

  it('is a no-op when clearing and nothing is linked', () => {
    expect(planDriverChange([], null)).toEqual({ unlink: [], link: null })
  })

  it('only unlinks the ids it was given', () => {
    expect(planDriverChange([5], 6).unlink).toEqual([5])
  })

  it('unlinks a duplicated link only once', () => {
    expect(planDriverChange([1, 1], 2)).toEqual({ unlink: [1], link: 2 })
  })

  it('is a no-op when the target is duplicated', () => {
    expect(planDriverChange([2, 2], 2)).toEqual({ unlink: [], link: null })
  })
})
