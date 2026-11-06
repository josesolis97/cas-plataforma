import { describe, expect, it } from 'vitest'
import { normalizeAddressQuery, parseSearchResults } from './addressSearch'

describe('normalizeAddressQuery', () => {
  it('trims and collapses whitespace', () => {
    expect(normalizeAddressQuery('  Corrientes    1000  ')).toBe('Corrientes 1000')
  })

  it.each([
    ['Av del Libertador 6562', 'Avenida del Libertador 6562'],
    ['av. del Libertador 6562', 'Avenida del Libertador 6562'],
    ['AVDA. Corrientes 1000', 'Avenida Corrientes 1000'],
    ['Avda Corrientes 1000', 'Avenida Corrientes 1000'],
    ['Gral. Paz 100', 'General Paz 100'],
    ['Pte. Perón 500', 'Presidente Perón 500'],
    ['Dr. Rivera 20', 'Doctor Rivera 20'],
    ['Pje. Sarmiento 40', 'Pasaje Sarmiento 40'],
    ['Bv. Oroño 1500', 'Boulevard Oroño 1500'],
    ['Bvd Oroño 1500', 'Boulevard Oroño 1500'],
  ])('expands abbreviations: %s', (input, expected) => {
    expect(normalizeAddressQuery(input)).toBe(expected)
  })

  it('expands an abbreviation glued to the next word', () => {
    expect(normalizeAddressQuery('Av.Corrientes 1000')).toBe('Avenida Corrientes 1000')
    expect(normalizeAddressQuery('AV.Corrientes 1000')).toBe('Avenida Corrientes 1000')
    expect(normalizeAddressQuery('Gral.Paz 100')).toBe('General Paz 100')
  })

  it('expands uppercase abbreviations', () => {
    expect(normalizeAddressQuery('AV. CORRIENTES 1000')).toBe('Avenida CORRIENTES 1000')
    expect(normalizeAddressQuery('AV CORRIENTES 1000')).toBe('Avenida CORRIENTES 1000')
  })

  it('expands consecutive abbreviations', () => {
    expect(normalizeAddressQuery('Av. Gral. Paz 100')).toBe('Avenida General Paz 100')
  })

  it('expands inner abbreviations too', () => {
    expect(normalizeAddressQuery('Calle Dr. Rivera esq Av. Paz')).toBe('Calle Doctor Rivera esq Avenida Paz')
  })

  it('does not touch abbreviations that are part of other words', () => {
    expect(normalizeAddressQuery('Avellaneda 100')).toBe('Avellaneda 100')
    expect(normalizeAddressQuery('Drago 200, Pteros')).toBe('Drago 200, Pteros')
    expect(normalizeAddressQuery('Gralito 5')).toBe('Gralito 5')
  })

  it('keeps commas next to an expanded word', () => {
    expect(normalizeAddressQuery('Av., Buenos Aires 100')).toBe('Avenida, Buenos Aires 100')
  })

  it('returns an empty string when there are fewer than 3 meaningful characters', () => {
    expect(normalizeAddressQuery('')).toBe('')
    expect(normalizeAddressQuery('   ')).toBe('')
    expect(normalizeAddressQuery('ab')).toBe('')
    expect(normalizeAddressQuery(' a . b ')).toBe('')
    expect(normalizeAddressQuery('Av.')).toBe('')
  })

  it('accepts exactly 3 meaningful characters', () => {
    expect(normalizeAddressQuery('Paz')).toBe('Paz')
  })
})

describe('parseSearchResults', () => {
  const item = (over: Record<string, unknown> = {}) => ({
    place_id: 1,
    lat: '-34.5455',
    lon: '-58.4651',
    display_name: 'Avenida del Libertador, 6562, Núñez, Buenos Aires, Comuna 13, Ciudad Autónoma de Buenos Aires, C1429, Argentina',
    address: { road: 'Avenida del Libertador', house_number: '6562', suburb: 'Núñez', city: 'Buenos Aires', state: 'Ciudad Autónoma de Buenos Aires' },
    ...over,
  })

  it('maps results to id, label and numeric coordinates', () => {
    expect(parseSearchResults([item()])).toEqual([
      { id: '1', label: 'Avenida del Libertador 6562, Núñez, Buenos Aires', lat: -34.5455, lon: -58.4651 },
    ])
  })

  it('builds the label without a house number', () => {
    const r = parseSearchResults([item({ address: { road: 'Corrientes', city: 'Pergamino' } })])
    expect(r[0].label).toBe('Corrientes, Pergamino')
  })

  it('does not repeat a part that equals the previous one', () => {
    const r = parseSearchResults([item({ address: { road: 'Maipú', suburb: 'Vicente López', city: 'Vicente López' } })])
    expect(r[0].label).toBe('Maipú, Vicente López')
  })

  it('falls back to display_name when there is no road', () => {
    const r = parseSearchResults([item({ address: { city: 'Rosario' }, display_name: 'Monumento a la Bandera, Rosario, Santa Fe, Argentina' })])
    expect(r[0].label).toBe('Monumento a la Bandera, Rosario, Santa Fe, Argentina')
  })

  it('falls back to display_name when there is no address', () => {
    const r = parseSearchResults([item({ address: undefined, display_name: 'Algún lugar' })])
    expect(r[0].label).toBe('Algún lugar')
  })

  it('skips invalid coordinates and entries without a label', () => {
    const r = parseSearchResults([
      item({ place_id: 1, lat: 'abc' }),
      item({ place_id: 2, lon: undefined }),
      item({ place_id: 3, lat: '95' }),
      item({ place_id: 4, lon: '-181' }),
      item({ place_id: 5, address: undefined, display_name: '' }),
      null,
      'x',
      item({ place_id: 6 }),
    ])
    expect(r.map((p) => p.id)).toEqual(['6'])
  })

  it('removes results with an identical label, keeping the first', () => {
    const r = parseSearchResults([item({ place_id: 1 }), item({ place_id: 2, lat: '-34.6' })])
    expect(r).toHaveLength(1)
    expect(r[0].id).toBe('1')
  })

  it('returns an empty list for anything that is not an array', () => {
    expect(parseSearchResults(null)).toEqual([])
    expect(parseSearchResults({ error: 'x' })).toEqual([])
    expect(parseSearchResults('<html>')).toEqual([])
  })
})
