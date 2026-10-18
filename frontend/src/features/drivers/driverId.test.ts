import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { newDriverUniqueId } from './driverId'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// Date.now() fijo en base 36
const NOW36 = new Date('2026-01-01T00:00:00Z').getTime().toString(36)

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
    expect(newDriverUniqueId()).toBe(`drv-${NOW36}ffffffff`)
  })

  it('falls back to Math.random without crypto', () => {
    vi.stubGlobal('crypto', undefined)
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    expect(newDriverUniqueId()).toBe(`drv-${(0.5).toString(36).slice(2)}${NOW36}`)
  })

  it('produces different ids for different random values', () => {
    vi.stubGlobal('crypto', undefined)
    vi.spyOn(Math, 'random').mockReturnValueOnce(0.25).mockReturnValueOnce(0.75)
    const first = newDriverUniqueId()
    const second = newDriverUniqueId()
    expect(first).toBe(`drv-${(0.25).toString(36).slice(2)}${NOW36}`)
    expect(second).toBe(`drv-${(0.75).toString(36).slice(2)}${NOW36}`)
    expect(first).not.toBe(second)
  })
})
