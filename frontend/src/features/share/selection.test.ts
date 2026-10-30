import { describe, expect, it } from 'vitest'
import { shareCamera, shownUnitId } from './selection'

describe('shownUnitId', () => {
  it('opens the only shared unit by default', () => {
    expect(shownUnitId([7], 'auto')).toBe(7)
    expect(shownUnitId([7], 99)).toBe(7)
  })

  it('keeps the only shared unit closed once the viewer closes it', () => {
    expect(shownUnitId([7], 'none')).toBeNull()
    expect(shownUnitId([7], 7)).toBe(7)
  })

  it('shows nothing with several units until one is picked', () => {
    expect(shownUnitId([1, 2], 'auto')).toBeNull()
    expect(shownUnitId([1, 2], 'none')).toBeNull()
    expect(shownUnitId([1, 2], 2)).toBe(2)
  })

  it('ignores a selection that is no longer shared', () => {
    expect(shownUnitId([1, 2], 3)).toBeNull()
  })

  it('has nothing to show without units', () => {
    expect(shownUnitId([], 1)).toBeNull()
  })
})

describe('shareCamera', () => {
  const features = [{ id: 1 }, { id: 2 }]

  it('follows the open unit', () => {
    expect(shareCamera(features, 2)).toEqual({ selected: features[1], follow: true })
  })

  it('does not follow without an open unit', () => {
    expect(shareCamera(features, null)).toEqual({ selected: null, follow: false })
  })

  it('does not follow a unit that has no position yet', () => {
    expect(shareCamera(features, 9)).toEqual({ selected: null, follow: false })
  })
})
