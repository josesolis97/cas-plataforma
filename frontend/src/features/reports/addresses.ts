import { api } from '@/api'
import type { RouteRow } from './routeRows'

// Reverse-geocoding helpers of the Recorrido report: coordinate keys, dedupe, merging results into
// rows, and a concurrency-limited runner. Pure (the lookup is injected), so it is easy to test.

export interface Coord {
  key: string
  lat: number
  lng: number
}

/** Rounded to 4 decimals (about 11 m): a parked vehicle costs a single lookup */
export const coordKey = (lat: number, lng: number) => `${lat.toFixed(4)},${lng.toFixed(4)}`

/** Unique coordinates (first occurrence) of the rows that Traccar left without an address */
export function coordsToLookup(rows: Pick<RouteRow, 'lat' | 'lng' | 'address'>[]): Coord[] {
  const seen = new Map<string, Coord>()
  for (const r of rows) {
    if (r.address) continue
    const key = coordKey(r.lat, r.lng)
    if (!seen.has(key)) seen.set(key, { key, lat: r.lat, lng: r.lng })
  }
  return [...seen.values()]
}

/** Rows with the geocoded address as location; no address found keeps the coordinates */
export function applyAddresses(rows: RouteRow[], resolved: ReadonlyMap<string, string | null>): RouteRow[] {
  return rows.map((r) => {
    if (r.address) return r
    const found = resolved.get(coordKey(r.lat, r.lng))
    return found ? { ...r, location: found } : r
  })
}

/** Addresses already looked up in this session, shared by the table and the exports */
export const addressCache = new Map<string, string | null>()

/** Rows that end up with only coordinates: no Traccar address and none found */
export function countWithoutAddress(rows: RouteRow[], resolved: ReadonlyMap<string, string | null>): number {
  return rows.filter((r) => !r.address && !resolved.get(coordKey(r.lat, r.lng))).length
}

const abortError = () => new DOMException('Aborted', 'AbortError')

export type Priority = 'low' | 'high'

export interface QueueOptions {
  lookup: (coord: Coord, signal: AbortSignal) => Promise<string | null>
  /** Only definitive answers are stored (an address, or null = nothing there), never failures */
  cache: Map<string, string | null>
  limit?: number
  /** Each slot rests this long after a lookup: keeps the request rate under the server's limit */
  pauseMs?: number
  /** Retries of a rate-limited or unreachable lookup, with backoff of backoffMs, 2x, 4x… */
  retries?: number
  backoffMs?: number
  /** After a 429 or a network error the pause is multiplied for slowMs */
  slowFactor?: number
  slowMs?: number
}

interface Waiter {
  resolve: (v: string | null) => void
  reject: (e: unknown) => void
}

interface Job {
  coord: Coord
  priority: Priority
  waiters: Set<Waiter>
  controller: AbortController
  attempt: number
  readyAt: number
  running: boolean
}

/** 429 (rate limited) and 0 (network) are worth another try; anything else would fail the same way */
const isRetryable = (e: unknown) => {
  const status = (e as { status?: number } | null)?.status
  return status === 429 || status === 0
}

/**
 * One queue for every address lookup of the app: at most `limit` at a time, paced, with the same
 * coordinate never fetched twice at once. High-priority jobs (exports) go before low ones (the table).
 */
export class GeocodeQueue {
  private readonly o: Required<QueueOptions>
  private pending: Job[] = []
  private readonly inflight = new Map<string, Job>()
  private busy = 0
  private slowUntil = 0
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(o: QueueOptions) {
    this.o = { limit: 4, pauseMs: 400, retries: 3, backoffMs: 1000, slowFactor: 4, slowMs: 10_000, ...o }
  }

  request(coord: Coord, { signal, priority = 'low' }: { signal?: AbortSignal; priority?: Priority } = {}): Promise<string | null> {
    if (signal?.aborted) return Promise.reject(abortError())
    if (this.o.cache.has(coord.key)) return Promise.resolve(this.o.cache.get(coord.key)!)

    let job = this.inflight.get(coord.key)
    if (!job) {
      job = { coord, priority, waiters: new Set(), controller: new AbortController(), attempt: 0, readyAt: 0, running: false }
      this.inflight.set(coord.key, job)
      this.pending.push(job)
    } else if (priority === 'high') {
      job.priority = 'high'
    }
    const shared = job

    return new Promise<string | null>((resolve, reject) => {
      const waiter: Waiter = { resolve, reject }
      shared.waiters.add(waiter)
      signal?.addEventListener(
        'abort',
        () => {
          if (!shared.waiters.delete(waiter)) return
          reject(abortError())
          if (shared.waiters.size === 0) this.drop(shared)
        },
        { once: true },
      )
      this.pump()
    })
  }

  private forget(job: Job) {
    if (this.inflight.get(job.coord.key) === job) this.inflight.delete(job.coord.key)
  }

  /** Nobody wants this job anymore */
  private drop(job: Job) {
    job.controller.abort()
    this.pending = this.pending.filter((j) => j !== job)
    // A later request for the same coordinate must start a fresh job, not join this cancelled one
    this.forget(job)
  }

  private pump() {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    const now = Date.now()
    while (this.busy < this.o.limit) {
      const ready = this.pending.filter((j) => j.readyAt <= now)
      const job = ready.find((j) => j.priority === 'high') ?? ready[0]
      if (!job) break
      this.pending = this.pending.filter((j) => j !== job)
      void this.run(job)
    }
    // Jobs waiting for their backoff: wake up when the first is due
    if (this.pending.length > 0 && this.busy < this.o.limit) {
      const next = Math.min(...this.pending.map((j) => j.readyAt))
      this.timer = setTimeout(() => this.pump(), Math.max(0, next - now))
    }
  }

  private async run(job: Job) {
    this.busy++
    job.running = true
    try {
      const address = await this.o.lookup(job.coord, job.controller.signal)
      if (!job.controller.signal.aborted) {
        this.o.cache.set(job.coord.key, address)
        this.forget(job)
        for (const w of job.waiters) w.resolve(address)
      }
    } catch (e) {
      if (job.controller.signal.aborted) {
        // Every caller left already
      } else if (isRetryable(e) && job.attempt < this.o.retries) {
        this.slowUntil = Date.now() + this.o.slowMs
        job.readyAt = Date.now() + this.o.backoffMs * 2 ** job.attempt++
        job.running = false
        this.pending.push(job)
      } else {
        if (isRetryable(e)) this.slowUntil = Date.now() + this.o.slowMs
        this.forget(job)
        for (const w of job.waiters) w.reject(e)
      }
    } finally {
      job.running = false
      this.release()
    }
  }

  /** The slot rests before taking the next job; callers never wait for this */
  private release() {
    const pause = Date.now() < this.slowUntil ? this.o.pauseMs * this.o.slowFactor : this.o.pauseMs
    const free = () => {
      this.busy--
      this.pump()
    }
    if (pause > 0) setTimeout(free, pause)
    else free()
  }
}

/** Server limit is 10 req/s per client (nginx nominatim_rl, burst 40): 4 slots resting 400 ms stay at 10 req/s */
export const geocodeQueue = new GeocodeQueue({
  lookup: (c, signal) => api.geocode(c.lat, c.lng, signal),
  cache: addressCache,
  limit: 4,
  pauseMs: 400,
})

export interface ResolveOptions {
  queue?: GeocodeQueue
  priority?: Priority
  signal?: AbortSignal
  onProgress?: (done: number, total: number) => void
  onResolved?: (key: string, address: string | null) => void
}

/**
 * Looks up every coordinate through the shared queue. A coordinate that cannot be resolved is skipped
 * (the caller keeps lat/lon); an abort rejects with AbortError at once.
 */
export async function resolveAddresses(coords: Coord[], opts: ResolveOptions = {}): Promise<void> {
  const { queue = geocodeQueue, priority = 'low', signal, onProgress, onResolved } = opts
  if (signal?.aborted) throw abortError()
  const total = coords.length
  let done = 0
  await Promise.all(
    coords.map(async (coord) => {
      try {
        const address = await queue.request(coord, { signal, priority })
        onResolved?.(coord.key, address)
      } catch (e) {
        if (signal?.aborted) throw e
        // Not cached: a later call may retry it
      }
      onProgress?.(++done, total)
    }),
  )
  if (signal?.aborted) throw abortError()
}
