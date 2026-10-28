import { describe, expect, it, vi } from 'vitest'
import { applyAddresses, coordKey, coordsToLookup, resolveAddresses, type Coord } from './addresses'
import type { RouteRow } from './routeRows'

const row = (over: Partial<RouteRow> = {}): RouteRow => ({
  id: 1,
  time: '2026-03-02T09:00:00.000Z',
  speedKmh: 0,
  temp: null,
  ignition: null,
  lat: -34.6,
  lng: -58.4,
  address: null,
  location: '-34.600000, -58.400000',
  event: '',
  ...over,
})

describe('coordKey', () => {
  it('rounds to 4 decimals (about 11 m)', () => {
    expect(coordKey(-34.60004, -58.39996)).toBe('-34.6000,-58.4000')
    expect(coordKey(-34.60004, -58.39996)).toBe(coordKey(-34.6, -58.4))
    expect(coordKey(-34.6001, -58.4)).not.toBe(coordKey(-34.6, -58.4))
  })
})

describe('coordsToLookup', () => {
  it('dedupes by rounded coordinate and skips rows that already have an address', () => {
    const coords = coordsToLookup([
      row({ id: 1 }),
      row({ id: 2, lat: -34.60001 }),
      row({ id: 3, lat: -34.7 }),
      row({ id: 4, lat: -34.9, address: 'Av. Siempre Viva 742' }),
    ])
    expect(coords.map((c) => c.key)).toEqual(['-34.6000,-58.4000', '-34.7000,-58.4000'])
  })
})

describe('applyAddresses', () => {
  it('keeps the Traccar address, uses the geocoded one, and falls back to coordinates', () => {
    const rows = [row({ id: 1, address: 'Propia', location: 'Propia' }), row({ id: 2 }), row({ id: 3, lat: -34.7, location: '-34.700000, -58.400000' })]
    const out = applyAddresses(rows, new Map([['-34.6000,-58.4000', 'Calle Falsa 123']]))
    expect(out.map((r) => r.location)).toEqual(['Propia', 'Calle Falsa 123', '-34.700000, -58.400000'])
  })

  it('ignores null results (no address found)', () => {
    expect(applyAddresses([row()], new Map([['-34.6000,-58.4000', null]]))[0].location).toBe('-34.600000, -58.400000')
  })
})

const coord = (i: number): Coord => ({ key: `k${i}`, lat: i, lng: i })

describe('resolveAddresses', () => {
  it('resolves everything, fills the cache and reports progress', async () => {
    const cache = new Map<string, string | null>()
    const progress: number[] = []
    await resolveAddresses([coord(1), coord(2), coord(3)], {
      lookup: async (c) => `addr ${c.key}`,
      cache,
      limit: 2,
      onProgress: (done, total) => progress.push(done * 10 + total),
    })
    expect([...cache]).toEqual([
      ['k1', 'addr k1'],
      ['k2', 'addr k2'],
      ['k3', 'addr k3'],
    ])
    expect(progress.at(-1)).toBe(33)
    expect(progress).toEqual([...progress].sort((a, b) => a - b))
  })

  it('never runs more than `limit` lookups at once', async () => {
    let running = 0
    let peak = 0
    await resolveAddresses(Array.from({ length: 12 }, (_, i) => coord(i)), {
      lookup: async () => {
        peak = Math.max(peak, ++running)
        await new Promise((r) => setTimeout(r, 2))
        running--
        return 'x'
      },
      cache: new Map(),
      limit: 4,
    })
    expect(peak).toBe(4)
  })

  it('skips cached coordinates but counts them as done', async () => {
    const lookup = vi.fn(async () => 'new')
    const cache = new Map<string, string | null>([['k1', 'old']])
    const progress: number[] = []
    await resolveAddresses([coord(1), coord(2)], { lookup, cache, onProgress: (d) => progress.push(d) })
    expect(lookup).toHaveBeenCalledTimes(1)
    expect(cache.get('k1')).toBe('old')
    expect(progress.at(-1)).toBe(2)
  })

  it('does not cache failures, so they can be retried, and keeps going', async () => {
    const cache = new Map<string, string | null>()
    await resolveAddresses([coord(1), coord(2)], {
      lookup: async (c) => {
        if (c.key === 'k1') throw new Error('429')
        return null
      },
      cache,
    })
    expect(cache.has('k1')).toBe(false)
    expect(cache.get('k2')).toBeNull()
  })

  it('reports each resolved coordinate', async () => {
    const seen: [string, string | null][] = []
    await resolveAddresses([coord(1)], { lookup: async () => 'A', cache: new Map(), onResolved: (k, v) => seen.push([k, v]) })
    expect(seen).toEqual([['k1', 'A']])
  })

  it('stops starting lookups once aborted and rejects with AbortError', async () => {
    const controller = new AbortController()
    const lookup = vi.fn(async () => {
      controller.abort()
      return 'x'
    })
    const result = resolveAddresses(Array.from({ length: 10 }, (_, i) => coord(i)), { lookup, cache: new Map(), limit: 1, signal: controller.signal })
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    expect(lookup).toHaveBeenCalledTimes(1)
  })

  it('rejects at once when already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const lookup = vi.fn()
    await expect(resolveAddresses([coord(1)], { lookup, cache: new Map(), signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(lookup).not.toHaveBeenCalled()
  })
})
