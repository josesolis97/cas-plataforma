import { describe, expect, it } from 'vitest'
import { userDisplayName, userInitial } from './userDisplay'

describe('userInitial', () => {
  it('keeps a whole emoji instead of half a surrogate pair', () => {
    expect(userInitial({ name: '🚚 Logística', email: '' })).toBe('🚚')
  })
  it('uses the first letter of the name, uppercased', () => {
    expect(userInitial({ name: 'jose solis', email: 'j@x.com' })).toBe('J')
  })
  it('falls back to the email initial when the name is blank', () => {
    expect(userInitial({ name: '  ', email: 'maria@x.com' })).toBe('M')
  })
  it('falls back to "?" with no name nor email', () => {
    expect(userInitial({ name: '', email: '' })).toBe('?')
    expect(userInitial(undefined)).toBe('?')
  })
})

describe('userDisplayName', () => {
  it('prefers the trimmed name, then the email, then a generic label', () => {
    expect(userDisplayName({ name: ' Ana ', email: 'a@x.com' })).toBe('Ana')
    expect(userDisplayName({ name: '', email: 'a@x.com' })).toBe('a@x.com')
    expect(userDisplayName({ name: '', email: '' })).toBe('Usuario')
    expect(userDisplayName(undefined)).toBe('Usuario')
  })
})
