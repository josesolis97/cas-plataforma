import { describe, expect, it } from 'vitest'
import { MIN_PASSWORD_LENGTH, validatePasswordChange } from './passwordRules'

const ok = { current: 'actual1', next: 'nueva123', confirm: 'nueva123' }

describe('validatePasswordChange', () => {
  it('accepts a valid change', () => {
    expect(validatePasswordChange(ok)).toEqual({})
  })
  it('requires every field', () => {
    expect(validatePasswordChange({ current: '', next: '', confirm: '' })).toEqual({
      current: 'Ingresá tu contraseña actual',
      next: 'Ingresá la nueva contraseña',
      confirm: 'Repetí la nueva contraseña',
    })
  })
  it('enforces the minimum length', () => {
    const short = 'a'.repeat(MIN_PASSWORD_LENGTH - 1)
    expect(validatePasswordChange({ ...ok, next: short, confirm: short }).next).toBe(`Debe tener al menos ${MIN_PASSWORD_LENGTH} caracteres`)
    const exact = 'a'.repeat(MIN_PASSWORD_LENGTH)
    expect(validatePasswordChange({ ...ok, next: exact, confirm: exact }).next).toBeUndefined()
  })
  it('requires the confirmation to match', () => {
    expect(validatePasswordChange({ ...ok, confirm: 'otra123' }).confirm).toBe('Las contraseñas no coinciden')
  })
  it('rejects reusing the current password', () => {
    expect(validatePasswordChange({ current: 'misma123', next: 'misma123', confirm: 'misma123' }).next).toBe('La nueva contraseña debe ser distinta de la actual')
  })
  it('does not compare the confirmation while the new password is empty', () => {
    expect(validatePasswordChange({ current: 'x', next: '', confirm: 'abc' }).confirm).toBeUndefined()
  })
  it('does not trim: spaces are valid characters', () => {
    expect(validatePasswordChange({ current: 'x', next: '      ', confirm: '      ' }).next).toBeUndefined()
  })
})
