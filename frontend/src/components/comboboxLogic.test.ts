import { describe, expect, it } from 'vitest'
import { effectiveValue, filterOptions, moveActive, panelRect, placement, selectableOptions, type OptionGroup } from './comboboxLogic'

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

describe('panelRect', () => {
  const vp = { width: 1000, height: 800 }
  const trigger = (o: Partial<{ top: number; bottom: number; left: number; width: number }> = {}) => ({
    top: 100, bottom: 140, left: 50, width: 200, ...o,
  })

  it('opens below the trigger when there is room', () => {
    expect(panelRect(trigger(), vp, 320)).toEqual({ side: 'bottom', top: 144, left: 50, width: 256, maxHeight: 320 })
  })

  it('flips up when there is more room above', () => {
    const r = panelRect(trigger({ top: 600, bottom: 640 }), { width: 1000, height: 700 }, 320)
    expect(r.side).toBe('top')
    expect(r.maxHeight).toBe(320)
    expect(r.bottom).toBe(700 - 600 + 4)
  })

  it('never goes under 120px of height on a tiny viewport', () => {
    expect(panelRect(trigger({ top: 40, bottom: 80 }), { width: 400, height: 100 }, 320).maxHeight).toBe(120)
  })

  it('clamps left so the panel stays on screen near the right edge', () => {
    const r = panelRect(trigger({ left: 300, width: 40 }), { width: 360, height: 800 }, 320)
    expect(r.width).toBe(256)
    expect(r.left).toBe(360 - 256 - 12)
  })

  it('shrinks the panel on viewports narrower than its minimum', () => {
    const r = panelRect(trigger({ left: 10, width: 100 }), { width: 200, height: 800 }, 320)
    expect(r.left).toBeGreaterThanOrEqual(0)
    expect(r.left + r.width).toBeLessThanOrEqual(200)
  })
})

describe('effectiveValue', () => {
  const opts: OptionGroup[] = [{ options: [{ value: '1', label: 'A' }] }]
  it('keeps a known value', () => expect(effectiveValue('1', opts)).toBe('1'))
  it('treats an unknown value as empty', () => expect(effectiveValue('9', opts)).toBe(''))
  it('keeps empty as empty', () => expect(effectiveValue('', opts)).toBe(''))
})

describe('selectableOptions', () => {
  it('flattens in order and leaves out disabled options', () => {
    const gs: OptionGroup[] = [
      { options: [{ value: 'x', label: 'Actual', disabled: true }, { value: '', label: 'Sin padre' }] },
      { label: 'G', options: [{ value: '1', label: 'Uno' }] },
    ]
    expect(selectableOptions(gs).map((o) => o.value)).toEqual(['', '1'])
  })
})

describe('effectiveValue with disabled options', () => {
  it('keeps a disabled current value so it is still shown', () => {
    expect(effectiveValue('x', [{ options: [{ value: 'x', label: 'Actual', disabled: true }] }])).toBe('x')
  })
})
