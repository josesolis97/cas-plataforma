import { describe, expect, it } from 'vitest'
import { applyAddressToDraft, changeDraftShape, DEFAULT_ADDRESS_CIRCLE_RADIUS_M, newDraft } from './draft'

const other = { id: '2', label: 'Corrientes 1000, Buenos Aires', lat: -34.6037, lon: -58.3816 }
const place = { id: '1', label: 'Avenida del Libertador 6562, Núñez', lat: -34.5455, lon: -58.4651 }

describe('applyAddressToDraft', () => {
  it('creates a default-radius circle centered on the place when the shape is a circle', () => {
    const d = applyAddressToDraft({ ...newDraft(), shape: 'circle' }, place)
    expect(d.area).toEqual({ shape: 'circle', center: [-58.4651, -34.5455], radiusM: DEFAULT_ADDRESS_CIRCLE_RADIUS_M })
    expect(DEFAULT_ADDRESS_CIRCLE_RADIUS_M).toBe(100)
  })

  it('moves an existing circle keeping its radius', () => {
    const base = { ...newDraft(), shape: 'circle' as const, area: { shape: 'circle' as const, center: [0, 0] as [number, number], radiusM: 250 } }
    expect(applyAddressToDraft(base, place).area).toEqual({ shape: 'circle', center: [-58.4651, -34.5455], radiusM: 250 })
  })

  it('does not create geometry for polygons and lines', () => {
    for (const shape of ['polygon', 'line'] as const) {
      const base = { ...newDraft(), shape }
      expect(applyAddressToDraft(base, place).area).toBeNull()
    }
  })

  it('keeps existing polygon geometry untouched', () => {
    const area = { shape: 'polygon' as const, rings: [[[1, 1], [2, 2], [3, 1]] as [number, number][]] }
    expect(applyAddressToDraft({ ...newDraft(), area }, place).area).toBe(area)
  })

  it('prefills an empty name with the label, trimmed to the 128-char field limit', () => {
    expect(applyAddressToDraft(newDraft(), place).name).toBe(place.label)
    expect(applyAddressToDraft({ ...newDraft(), name: '   ' }, place).name).toBe(place.label)
    expect(applyAddressToDraft(newDraft(), { ...place, label: 'x'.repeat(300) }).name).toHaveLength(128)
  })

  it('keeps a name the user already typed', () => {
    expect(applyAddressToDraft({ ...newDraft(), name: 'Depósito' }, place).name).toBe('Depósito')
  })
})

describe('applyAddressToDraft: auto-filled name', () => {
  it('replaces the name it filled itself when another address is picked', () => {
    const first = applyAddressToDraft(newDraft(), place)
    expect(applyAddressToDraft(first, other).name).toBe(other.label)
  })

  it('never replaces a name the user typed, even after the first auto-fill', () => {
    const first = applyAddressToDraft(newDraft(), place)
    const typed = { ...first, name: 'Depósito norte' }
    const second = applyAddressToDraft(typed, other)
    expect(second.name).toBe('Depósito norte')
    // and stays protected for later picks
    expect(applyAddressToDraft(second, place).name).toBe('Depósito norte')
  })

  it('treats a name edited back to the previous label as still auto-filled', () => {
    const first = applyAddressToDraft(newDraft(), place)
    expect(applyAddressToDraft({ ...first, name: place.label }, other).name).toBe(other.label)
  })

  it('stores the picked location as the anchor, as a new array on every pick', () => {
    const a = applyAddressToDraft(newDraft(), place)
    const b = applyAddressToDraft(a, place)
    expect(a.anchor).toEqual([place.lon, place.lat])
    expect(b.anchor).toEqual(a.anchor)
    expect(b.anchor).not.toBe(a.anchor)
  })

  it('does not put the anchor or auto-name in a fresh draft', () => {
    expect(newDraft().anchor).toBeNull()
    expect(newDraft().autoName).toBeNull()
  })
})

describe('changeDraftShape', () => {
  it('clears the area when changing shape', () => {
    const d = { ...newDraft(), area: { shape: 'polygon' as const, rings: [[[1, 1]] as [number, number][]] } }
    expect(changeDraftShape(d, 'line')).toMatchObject({ shape: 'line', area: null })
  })

  it('creates the default circle at the picked address when switching to circle', () => {
    const d = applyAddressToDraft(newDraft(), place)
    expect(changeDraftShape(d, 'circle')).toMatchObject({
      shape: 'circle',
      area: { shape: 'circle', center: [place.lon, place.lat], radiusM: DEFAULT_ADDRESS_CIRCLE_RADIUS_M },
    })
  })

  it('leaves the circle empty when there is no picked address', () => {
    expect(changeDraftShape(newDraft(), 'circle').area).toBeNull()
  })

  it('creates nothing for polygon or line even with a picked address', () => {
    const d = applyAddressToDraft({ ...newDraft(), shape: 'circle' }, place)
    expect(changeDraftShape(d, 'polygon').area).toBeNull()
    expect(changeDraftShape(d, 'line').area).toBeNull()
  })
})
