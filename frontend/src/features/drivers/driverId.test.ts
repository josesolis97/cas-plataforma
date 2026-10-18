import { afterEach, describe, expect, it, vi } from 'vitest'
import { newDriverUniqueId } from './driverId'

afterEach(() => vi.unstubAllGlobals())

describe('newDriverUniqueId', () => {
  it('uses randomUUID when available', () => {
    vi.stubGlobal('crypto', { randomUUID: () => 'uuid-1' })
    expect(newDriverUniqueId()).toBe('drv-uuid-1')
  })

  it('falls back to getRandomValues', () => {
    vi.stubGlobal('crypto', {
      getRandomValues: (a: Uint8Array) => {
        a.fill(255)
        return a
      },
    })
    expect(newDriverUniqueId()).toMatch(/^drv-[0-9a-z]+ffffffff/)
  })

  it('falls back to Math.random without crypto', () => {
    vi.stubGlobal('crypto', undefined)
    expect(newDriverUniqueId()).toMatch(/^drv-[0-9a-z]+$/)
  })

  it('produces different ids on each call', () => {
    vi.stubGlobal('crypto', undefined)
    expect(newDriverUniqueId()).not.toBe(newDriverUniqueId())
  })
})
