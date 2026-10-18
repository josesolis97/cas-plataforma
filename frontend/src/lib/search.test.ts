import { describe, expect, it } from 'vitest'
import { fold } from './search'

describe('fold', () => {
  it('removes accents and lowercases', () => {
    expect(fold('CÁMIÓN Ñandú')).toBe('camion nandu')
  })

  it('folds ñ to n so searches match both spellings', () => {
    expect(fold('Ñ')).toBe('n')
    expect(fold('año')).toBe('ano')
  })

  it('trims the edges and keeps inner spaces', () => {
    expect(fold('  Grúa  Norte ')).toBe('grua  norte')
  })
})
