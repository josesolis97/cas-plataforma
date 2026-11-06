import type { LngLat, Position } from '@/api/types'
import { runBatch } from './batch'

// Ajuste del recorrido a las calles con el OSRM propio (/match). Todo es lógica pura salvo `matchRoute`,
// que recibe la función que hace el pedido para poder probarla sin red.

/**
 * Un hueco mayor entre dos puntos corta el recorrido en pedidos distintos. OSRM con gaps=split documenta 60 s
 * (no pude verificar el código fuente sin red); en una respuesta real (fixtures/osrm-real.json) cortó además en
 * paradas con huecos de 31 a 51 s, y no en huecos de 20 a 24 s. Los cortes que OSRM haga igual se unen en
 * mergeMatchedGeometry con una recta entre los puntos ajustados, así que no hace falta afinar este valor.
 */
export const MAX_GAP_MS = 60_000
/** Separación mínima entre pedidos (8 por segundo), además del límite de pedidos en paralelo */
export const MIN_INTERVAL_MS = 125
/** Hasta cuántos vértices adelante se busca el punto ajustado en la geometría, y a qué distancia máxima (grados) puede quedar */
const MAX_VERTEX_JUMP = 500
const MAX_VERTEX_DIST2 = 1e-4 ** 2
/** Máximo de coordenadas por pedido (el límite por defecto de osrm-routed y de nginx) */
export const CHUNK_SIZE = 100
export const CONCURRENCY = 3

export interface MatchPoint {
  /** Índice del punto original */
  index: number
  lng: number
  lat: number
  /** Segundos unix */
  t: number
}

export type MatchSegment = MatchPoint[]

export interface OsrmTracepoint {
  location: LngLat
  matchings_index: number
  waypoint_index: number
}

export interface OsrmResponse {
  code: string
  matchings?: { geometry: { coordinates: LngLat[] } }[]
  tracepoints?: (OsrmTracepoint | null)[]
}

export interface ChunkResult {
  chunk: MatchPoint[]
  /** null si el pedido falló */
  response: OsrmResponse | null
}

export interface MatchedRoute {
  /** Toda la traza, para el contorno, el resplandor y las flechas */
  line: LngLat[]
  /** Un tramo por par de puntos originales consecutivos, con la velocidad con la que se colorea */
  segments: { coords: LngLat[]; speed: number }[]
}

/**
 * Descarta los puntos inválidos o sin hora válida. De una racha detenida (mismas coordenadas) conserva el primer y el
 * último punto, cada uno con su hora: así ninguno de los dos lados queda con un hueco de tiempo artificial.
 * Corta donde hay huecos de más de MAX_GAP_MS.
 */
export function prepareForMatching(positions: Position[]): MatchSegment[] {
  const segments: MatchSegment[] = []
  let current: MatchSegment = []
  let lastTime = 0
  let hasTail = false
  const flush = () => {
    if (current.length > 1) segments.push(current)
    current = []
    hasTail = false
  }
  positions.forEach((p, index) => {
    const time = Date.parse(p.time)
    if (p.valid === false || !Number.isFinite(time) || !Number.isFinite(p.lat) || !Number.isFinite(p.lng)) return
    const t = Math.floor(time / 1000)
    const prev = current.at(-1)
    if (prev && prev.lng === p.lng && prev.lat === p.lat && time - lastTime <= MAX_GAP_MS) {
      if (hasTail) {
        prev.index = index
        prev.t = t
      } else {
        current.push({ index, lng: p.lng, lat: p.lat, t })
        hasTail = true
      }
      lastTime = time
      return
    }
    if (prev && time - lastTime > MAX_GAP_MS) flush()
    hasTail = false
    current.push({ index, lng: p.lng, lat: p.lat, t })
    lastTime = time
  })
  flush()
  return segments
}

/** Trozos de a `size` puntos que comparten `overlap` puntos, para que el camino quede continuo entre pedidos */
export function chunkSegment(segment: MatchSegment, size = CHUNK_SIZE, overlap = 1): MatchPoint[][] {
  const chunks: MatchPoint[][] = []
  for (let start = 0; ; start += size - overlap) {
    chunks.push(segment.slice(start, start + size))
    if (start + size >= segment.length) break
  }
  return chunks
}

/** Ruta relativa del proxy de nginx. OSRM rechaza tiempos que no crecen, así que los repetidos se corren +1 s */
export function buildMatchUrl(chunk: MatchPoint[]): string {
  const coords = chunk.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';')
  let last = -Infinity
  const times = chunk.map((p) => (last = Math.max(p.t, last + 1)))
  return `/osrm/match/${coords}?timestamps=${times.join(';')}`
}

const EPS2 = 2e-6 ** 2
const dist2 = (a: LngLat, b: LngLat) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2

/** Para cada tracepoint, el vértice de la geometría de su matching donde cae (la búsqueda solo avanza) */
function vertexIndices(response: OsrmResponse) {
  const tracepoints = response.tracepoints ?? []
  const result: ({ matching: number; vertex: number } | null)[] = tracepoints.map(() => null)
  const byMatching = new Map<number, number[]>()
  tracepoints.forEach((t, i) => {
    if (t) byMatching.set(t.matchings_index, [...(byMatching.get(t.matchings_index) ?? []), i])
  })
  for (const [matching, indices] of byMatching) {
    const coords = response.matchings?.[matching]?.geometry.coordinates
    if (!coords?.length) continue
    indices.sort((a, b) => tracepoints[a]!.waypoint_index - tracepoints[b]!.waypoint_index)
    let cursor = 0
    for (const i of indices) {
      const target = tracepoints[i]!.location
      let best = -1
      let bestDist = Infinity
      for (let v = cursor; v < Math.min(coords.length, cursor + MAX_VERTEX_JUMP); v++) {
        const d = dist2(coords[v], target)
        if (d < bestDist) {
          best = v
          bestDist = d
        }
        if (d <= EPS2) break
      }
      // Un tracepoint siempre cae sobre la geometría; si no se encuentra cerca, ese punto queda sin resolver
      if (best < 0 || bestDist > MAX_VERTEX_DIST2) continue
      result[i] = { matching, vertex: best }
      cursor = best
    }
  }
  return result
}

const lerp = (a: LngLat, b: LngLat, t: number): LngLat => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]

/**
 * Une las respuestas de OSRM en lo que dibuja el mapa. Cada par de puntos originales consecutivos recibe el
 * tramo de la geometría ajustada entre sus dos puntos ajustados (así la velocidad sigue coloreando cada tramo).
 * Donde OSRM no resolvió algo dentro de un pedido que sí respondió (tracepoint nulo, matchings distintos, hueco
 * de tiempo, punto inválido o racha detenida de por medio) se une el último punto ajustado con el siguiente por una
 * recta, repartida entre los pares afectados: nunca pasa por los puntos GPS crudos, que quedan fuera de la calle.
 * Si el pedido falló o no hay con qué unir, queda el segmento recto original.
 */
export function mergeMatchedGeometry(positions: Position[], results: ChunkResult[]): MatchedRoute {
  if (positions.length < 2) return { line: [], segments: [] }
  const pairs = positions.length - 1
  const raw = positions.map((p): LngLat => [p.lng, p.lat])
  const snapped: (LngLat | undefined)[] = new Array(positions.length)
  const matched = new Map<number, LngLat[]>()
  const bridgeable: boolean[] = new Array(pairs).fill(false)
  const flag = (from: number, to: number) => {
    for (let i = from; i < to; i++) bridgeable[i] = true
  }
  const usable = (r: ChunkResult): r is ChunkResult & { response: OsrmResponse } => r.response?.code === 'Ok' && r.chunk.length > 1

  results.forEach((result, n) => {
    if (!usable(result)) return
    const { chunk, response } = result
    const vertices = vertexIndices(response)
    chunk.forEach((point, k) => {
      const location = response.tracepoints?.[k]?.location
      if (location) snapped[point.index] ??= location
    })
    for (let k = 0; k < chunk.length - 1; k++) {
      const p = chunk[k]
      const q = chunk[k + 1]
      const a = vertices[k]
      const b = vertices[k + 1]
      if (q.index !== p.index + 1 || !a || !b || a.matching !== b.matching || b.vertex < a.vertex) continue
      const coords = response.matchings![a.matching].geometry.coordinates.slice(a.vertex, b.vertex + 1)
      matched.set(p.index, coords.length > 1 ? coords : [response.tracepoints![k]!.location, response.tracepoints![k + 1]!.location])
    }
    flag(chunk[0].index, chunk.at(-1)!.index)
    // Hueco entre dos tramos que respondieron: se une entre sus extremos ajustados
    const next = results[n + 1]
    if (next && usable(next)) flag(chunk.at(-1)!.index, next.chunk[0].index)
  })

  const segments: MatchedRoute['segments'] = []
  const speed = (i: number) => positions[i + 1].speedKmh
  for (let i = 0; i < pairs; ) {
    const direct = matched.get(i)
    if (direct) {
      segments.push({ coords: direct, speed: speed(i) })
      i++
    } else if (bridgeable[i]) {
      let last = i
      while (last + 1 < pairs && bridgeable[last + 1] && !matched.has(last + 1)) last++
      const from = snapped[i]
      const to = snapped[last + 1]
      const count = last - i + 1
      for (let k = 0; k < count; k++) {
        const coords: LngLat[] =
          from && to
            ? [k === 0 ? from : lerp(from, to, k / count), k === count - 1 ? to : lerp(from, to, (k + 1) / count)]
            : [raw[i + k], raw[i + k + 1]]
        segments.push({ coords, speed: speed(i + k) })
      }
      i = last + 1
    } else {
      segments.push({ coords: [raw[i], raw[i + 1]], speed: speed(i) })
      i++
    }
  }

  const line: LngLat[] = []
  for (const { coords } of segments) {
    for (const c of coords) {
      const last = line.at(-1)
      if (!last || last[0] !== c[0] || last[1] !== c[1]) line.push(c)
    }
  }
  return { line, segments }
}

/** Respuestas ya obtenidas por pedido (clave: la URL, que identifica los puntos y las horas), con tope y descarte del menos usado */
export function createChunkCache(max = 2000) {
  const map = new Map<string, OsrmResponse>()
  return {
    get(url: string) {
      const hit = map.get(url)
      if (hit) {
        map.delete(url)
        map.set(url, hit)
      }
      return hit
    },
    set(url: string, response: OsrmResponse) {
      map.delete(url)
      map.set(url, response)
      if (map.size > max) map.delete(map.keys().next().value!)
    },
  }
}
export type ChunkCache = ReturnType<typeof createChunkCache>

export interface MatchOutcome {
  /** null si no había nada que ajustar */
  geometry: MatchedRoute | null
  total: number
  /** Pedidos sin respuesta utilizable: en esos trozos se dibuja el recorrido original */
  failed: number
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(signal.reason)
      },
      { once: true },
    )
  })

/** Ajusta todo el recorrido. Rechaza solo si se aborta; los pedidos que fallan quedan como tramos rectos */
export async function matchRoute(
  positions: Position[],
  fetchMatch: (url: string, signal?: AbortSignal) => Promise<OsrmResponse>,
  opts: {
    concurrency?: number
    /** Separación mínima entre pedidos a la red (los que salen del cache no cuentan) */
    minIntervalMs?: number
    cache?: ChunkCache
    signal?: AbortSignal
    onProgress?: (done: number, total: number) => void
  } = {},
): Promise<MatchOutcome> {
  const chunks = prepareForMatching(positions).flatMap((segment) => chunkSegment(segment))
  if (!chunks.length) return { geometry: null, total: 0, failed: 0 }
  const { signal, cache } = opts
  const interval = opts.minIntervalMs ?? MIN_INTERVAL_MS
  let nextSlot = 0
  const pace = async () => {
    const now = performance.now()
    const at = Math.max(now, nextSlot)
    nextSlot = at + interval
    if (at > now) await sleep(at - now, signal)
  }
  opts.onProgress?.(0, chunks.length)
  const batch = await runBatch(
    chunks,
    async (chunk) => {
      signal?.throwIfAborted()
      const url = buildMatchUrl(chunk)
      const hit = cache?.get(url)
      if (hit) return hit
      await pace()
      const response = await fetchMatch(url, signal)
      if (response.code === 'Ok') cache?.set(url, response)
      return response
    },
    { limit: opts.concurrency ?? CONCURRENCY, fatal: () => !!signal?.aborted, onProgress: opts.onProgress },
  )
  signal?.throwIfAborted()
  const results: ChunkResult[] = chunks.map((chunk) => ({ chunk, response: null }))
  for (const { item, value } of batch.ok) results[chunks.indexOf(item)].response = value
  const failed = results.filter((r) => r.response?.code !== 'Ok').length
  return { geometry: mergeMatchedGeometry(positions, results), total: chunks.length, failed }
}
