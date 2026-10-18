import { describe, expect, it } from 'vitest'
import { isUnchangedName } from './names'

describe('isUnchangedName', () => {
  it('treats the same trimmed name as a no-op rename', () => {
    expect(isUnchangedName('  Norte ', 'Norte')).toBe(true)
    expect(isUnchangedName('Norte 2', 'Norte')).toBe(false)
    expect(isUnchangedName('x', undefined)).toBe(false)
  })
})
