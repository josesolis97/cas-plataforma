import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GeocodeQueue, applyAddresses, coordKey, coordsToLookup, countWithoutAddress, resolveAddresses, type Coord } from './addresses'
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

describe('countWithoutAddress', () => {
  it('counts the rows that still have only coordinates', () => {
    const rows = [row({ id: 1, address: 'Propia' }), row({ id: 2 }), row({ id: 3, lat: -34.7 }), row({ id: 4, lat: -34.8 })]
    const resolved = new Map<string, string | null>([
      ['-34.6000,-58.4000', 'Calle 1'],
      ['-34.7000,-58.4000', null],
    ])
    expect(countWithoutAddress(rows, resolved)).toBe(2)
  })
})

const coord = (i: number): Coord => ({ key: `k${i}`, lat: i, lng: i })
const rateLimited = () => Object.assign(new Error('429'), { status: 429 })

type Lookup = (c: Coord, signal: AbortSignal) => Promise<string | null>
const queueOf = (lookup: Lookup, over: Partial<ConstructorParameters<typeof GeocodeQueue>[0]> = {}) =>
  new GeocodeQueue({ lookup, cache: new Map(), limit: 4, pauseMs: 0, ...over })

describe('GeocodeQueue', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('shares an in-flight lookup between callers of the same coordinate', async () => {
    const lookup = vi.fn<Lookup>(async () => 'A')
    const q = queueOf(lookup)
    const [a, b] = await Promise.all([q.request(coord(1)), q.request(coord(1))])
    expect([a, b]).toEqual(['A', 'A'])
    expect(lookup).toHaveBeenCalledTimes(1)
    // And a finished one comes from the cache
    await q.request(coord(1))
    expect(lookup).toHaveBeenCalledTimes(1)
  })

  it('never runs more than `limit` lookups at once', async () => {
    let running = 0
    let peak = 0
    const q = queueOf(
      async () => {
        peak = Math.max(peak, ++running)
        await new Promise((r) => setTimeout(r, 5))
        running--
        return 'x'
      },
      { limit: 4 },
    )
    const all = Promise.all(Array.from({ length: 12 }, (_, i) => q.request(coord(i))))
    await vi.advanceTimersByTimeAsync(100)
    await all
    expect(peak).toBe(4)
  })

  it('serves high-priority jobs before low-priority ones that are still waiting', async () => {
    const order: string[] = []
    const q = queueOf(async (c) => (order.push(c.key), 'x'), { limit: 1 })
    const jobs = [q.request(coord(1)), q.request(coord(2)), q.request(coord(3)), q.request(coord(4), { priority: 'high' })]
    await vi.advanceTimersByTimeAsync(10)
    await Promise.all(jobs)
    expect(order).toEqual(['k1', 'k4', 'k2', 'k3'])
  })

  it('upgrades a waiting job when an export asks for the same coordinate', async () => {
    const order: string[] = []
    const q = queueOf(async (c) => (order.push(c.key), 'x'), { limit: 1 })
    const jobs = [q.request(coord(1)), q.request(coord(2)), q.request(coord(3)), q.request(coord(3), { priority: 'high' })]
    await vi.advanceTimersByTimeAsync(10)
    await Promise.all(jobs)
    expect(order).toEqual(['k1', 'k3', 'k2'])
  })

  it('retries 429 with 1 s, 2 s and 4 s backoff and then succeeds', async () => {
    const lookup = vi.fn<Lookup>().mockRejectedValueOnce(rateLimited()).mockRejectedValueOnce(rateLimited()).mockResolvedValue('OK')
    const cache = new Map<string, string | null>()
    const q = queueOf(lookup, { cache })
    const result = q.request(coord(1))
    await vi.advanceTimersByTimeAsync(0)
    expect(lookup).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(999)
    expect(lookup).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(lookup).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1999)
    expect(lookup).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(lookup).toHaveBeenCalledTimes(3)
    await expect(result).resolves.toBe('OK')
    expect(cache.get('k1')).toBe('OK')
  })

  it('gives up after 3 retries, rejects and does not cache the failure', async () => {
    const lookup = vi.fn<Lookup>(async () => {
      throw rateLimited()
    })
    const cache = new Map<string, string | null>()
    const q = queueOf(lookup, { cache })
    const result = q.request(coord(1))
    const settled = result.catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(1000 + 2000 + 4000)
    expect(await settled).toMatchObject({ status: 429 })
    expect(lookup).toHaveBeenCalledTimes(4)
    expect(cache.has('k1')).toBe(false)
    // A later request tries again from scratch
    q.request(coord(1)).catch(() => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(lookup).toHaveBeenCalledTimes(5)
  })

  it('retries network errors (status 0) too, but not other failures', async () => {
    const net = vi.fn<Lookup>().mockRejectedValueOnce(Object.assign(new Error('net'), { status: 0 })).mockResolvedValue('OK')
    const q1 = queueOf(net)
    const r1 = q1.request(coord(1))
    await vi.advanceTimersByTimeAsync(1000)
    await expect(r1).resolves.toBe('OK')

    const bad = vi.fn<Lookup>(async () => {
      throw Object.assign(new Error('boom'), { status: 500 })
    })
    const r2 = queueOf(bad).request(coord(2)).catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await r2).toMatchObject({ status: 500 })
    expect(bad).toHaveBeenCalledTimes(1)
  })

  it('slows the whole queue down after a 429', async () => {
    const starts: Record<string, number> = {}
    const t0 = Date.now()
    let failed = false
    const q = queueOf(
      async (c) => {
        starts[c.key] = Date.now() - t0
        if (c.key === 'k1' && !failed) {
          failed = true
          throw rateLimited()
        }
        return 'x'
      },
      { limit: 1, pauseMs: 100 },
    )
    const jobs = [q.request(coord(1)), q.request(coord(2))]
    await vi.advanceTimersByTimeAsync(399)
    expect(starts.k2).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(starts.k2).toBe(400)
    await vi.advanceTimersByTimeAsync(5000)
    await Promise.all(jobs)
  })

  it('rejects an aborted caller at once, even while the queue is pausing', async () => {
    const q = queueOf(async () => 'x', { limit: 1, pauseMs: 400 })
    await q.request(coord(1))
    const controller = new AbortController()
    const waiting = q.request(coord(2), { signal: controller.signal })
    const caught = waiting.catch((e: unknown) => e)
    controller.abort()
    // No timer advanced: the 400 ms pause is not awaited
    expect(await caught).toMatchObject({ name: 'AbortError' })
  })

  it('keeps a shared lookup alive while another caller still wants it, and cancels it when none does', async () => {
    let seen: AbortSignal | undefined
    const q = queueOf(
      (_c, signal) => {
        seen = signal
        return new Promise<string | null>((resolve) => setTimeout(() => resolve('late'), 50))
      },
      { limit: 1 },
    )
    const c1 = new AbortController()
    const c2 = new AbortController()
    const a = q.request(coord(1), { signal: c1.signal }).catch((e: unknown) => e)
    const b = q.request(coord(1), { signal: c2.signal })
    await vi.advanceTimersByTimeAsync(0)
    c1.abort()
    expect(await a).toMatchObject({ name: 'AbortError' })
    expect(seen!.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(50)
    await expect(b).resolves.toBe('late')

    const c3 = new AbortController()
    const d = q.request(coord(9), { signal: c3.signal }).catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(0)
    c3.abort()
    await d
    expect(seen!.aborted).toBe(true)
  })

  it('rejects at once when the signal is already aborted', async () => {
    const lookup = vi.fn<Lookup>()
    const controller = new AbortController()
    controller.abort()
    await expect(queueOf(lookup).request(coord(1), { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(lookup).not.toHaveBeenCalled()
  })
})

describe('resolveAddresses', () => {
  it('resolves through the queue, reporting progress and each resolved coordinate', async () => {
    const q = queueOf(async (c) => `addr ${c.key}`)
    const progress: number[] = []
    const seen: string[] = []
    await resolveAddresses([coord(1), coord(2), coord(3)], {
      queue: q,
      onProgress: (done, total) => progress.push(done * 10 + total),
      onResolved: (k) => seen.push(k),
    })
    expect(seen.sort()).toEqual(['k1', 'k2', 'k3'])
    expect(progress.at(-1)).toBe(33)
    expect(progress).toEqual([...progress].sort((a, b) => a - b))
  })

  it('counts cached coordinates as done and skips failed ones', async () => {
    const cache = new Map<string, string | null>([['k1', 'old']])
    const q = queueOf(
      async (c) => {
        if (c.key === 'k2') throw Object.assign(new Error('x'), { status: 500 })
        return 'new'
      },
      { cache },
    )
    const progress: number[] = []
    await resolveAddresses([coord(1), coord(2), coord(3)], { queue: q, onProgress: (d) => progress.push(d) })
    expect(progress.at(-1)).toBe(3)
    expect([...cache]).toEqual([['k1', 'old'], ['k3', 'new']])
  })

  it('rejects with AbortError when aborted', async () => {
    const controller = new AbortController()
    const q = queueOf(() => new Promise<string | null>(() => {}), { limit: 1 })
    const result = resolveAddresses([coord(1), coord(2)], { queue: q, signal: controller.signal }).catch((e: unknown) => e)
    controller.abort()
    expect(await result).toMatchObject({ name: 'AbortError' })
  })
})
