import { describe, expect, it } from 'vitest'
import { filterOptions, moveActive, placement, type OptionGroup } from './comboboxLogic'

const groups: OptionGroup[] = [
  { label: 'Norte', options: [{ value: '1', label: 'Camión 1', keywords: 'Norte' }, { value: '2', label: 'Grúa' }] },
  { label: 'Sur', options: [{ value: '3', label: 'Pickup' }] },
  { options: [{ value: '4', label: 'Sin grupo' }] },
]

describe('filterOptions', () => {
  it('returns everything on an empty query', () => {
    expect(filterOptions(groups, '  ')).toEqual(groups)
  })

  it('is accent and case insensitive and keeps the header of matches only', () => {
    expect(filterOptions(groups, 'CAMION')).toEqual([{ label: 'Norte', options: [groups[0].options[0]] }])
    expect(filterOptions(groups, 'gr')).toEqual([{ label: 'Norte', options: [groups[0].options[1]] }, groups[2]])
  })

  it('matches on keywords', () => {
    expect(filterOptions(groups, 'norte')[0].options.map((o) => o.value)).toEqual(['1'])
  })

  it('drops empty groups and returns [] when nothing matches', () => {
    expect(filterOptions(groups, 'zzz')).toEqual([])
  })
})

describe('moveActive', () => {
  it('moves and clamps at the edges', () => {
    expect(moveActive(3, 0, 'ArrowDown')).toBe(1)
    expect(moveActive(3, 2, 'ArrowDown')).toBe(2)
    expect(moveActive(3, 0, 'ArrowUp')).toBe(0)
    expect(moveActive(3, 2, 'ArrowUp')).toBe(1)
  })

  it('jumps with Home and End and starts from nothing', () => {
    expect(moveActive(4, 2, 'Home')).toBe(0)
    expect(moveActive(4, 1, 'End')).toBe(3)
    expect(moveActive(4, -1, 'ArrowDown')).toBe(0)
    expect(moveActive(4, -1, 'ArrowUp')).toBe(3)
  })

  it('returns -1 without options', () => {
    expect(moveActive(0, -1, 'ArrowDown')).toBe(-1)
  })
})

describe('placement', () => {
  it('opens below when it fits', () => {
    expect(placement(400, 100, 320)).toEqual({ side: 'bottom', maxHeight: 320 })
  })

  it('flips up when there is more room above', () => {
    expect(placement(150, 500, 320)).toEqual({ side: 'top', maxHeight: 320 })
  })

  it('caps the height to the available space', () => {
    expect(placement(200, 120, 320)).toEqual({ side: 'bottom', maxHeight: 200 })
    expect(placement(100, 250, 320)).toEqual({ side: 'top', maxHeight: 250 })
  })
})
