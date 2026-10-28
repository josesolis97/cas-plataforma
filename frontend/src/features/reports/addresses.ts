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
export function coordsToLookup(rows: RouteRow[]): Coord[] {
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

/** Server limit is 10 req/s per client (nginx nominatim_rl, burst 40): 4 workers pausing 400 ms stay at 10 req/s */
export const GEOCODE_CONCURRENCY = 4
export const GEOCODE_PAUSE_MS = 400

const abortError = () => new DOMException('Aborted', 'AbortError')

export interface ResolveOptions {
  lookup: (coord: Coord, signal: AbortSignal) => Promise<string | null>
  /** Shared across calls. Only definitive answers are stored (an address or null = nothing there), never failures */
  cache: Map<string, string | null>
  limit?: number
  /** Wait after each lookup, per worker: keeps the request rate under the server's limit */
  pauseMs?: number
  signal?: AbortSignal
  onProgress?: (done: number, total: number) => void
  onResolved?: (key: string, address: string | null) => void
}

/** Looks up the coordinates not in the cache, `limit` at a time. A failed lookup is skipped; an abort rejects with AbortError */
export async function resolveAddresses(coords: Coord[], opts: ResolveOptions): Promise<void> {
  const { lookup, cache, limit = 4, pauseMs = 0, onProgress } = opts
  const inner = new AbortController()
  const stop = () => inner.abort()
  if (opts.signal?.aborted) throw abortError()
  opts.signal?.addEventListener('abort', stop, { once: true })

  const total = coords.length
  let done = 0
  const pending = coords.filter((c) => !cache.has(c.key))
  done = total - pending.length
  if (done > 0) onProgress?.(done, total)

  let next = 0
  const worker = async () => {
    while (next < pending.length && !inner.signal.aborted) {
      const coord = pending[next++]
      try {
        const address = await lookup(coord, inner.signal)
        if (inner.signal.aborted) return
        cache.set(coord.key, address)
        opts.onResolved?.(coord.key, address)
      } catch {
        // Not cached: a later call may retry it
      }
      onProgress?.(++done, total)
      if (pauseMs > 0 && next < pending.length) await new Promise((r) => setTimeout(r, pauseMs))
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(limit, pending.length) }, worker))
  } finally {
    opts.signal?.removeEventListener('abort', stop)
  }
  if (opts.signal?.aborted) throw abortError()
}
