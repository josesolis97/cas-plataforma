import { describe, expect, it } from 'vitest'
import type { Position } from '@/api'
import fixture from './fixtures/osrm-real.json'
import {
  buildMatchUrl,
  chunkSegment,
  createChunkCache,
  matchRoute,
  mergeMatchedGeometry,
  prepareForMatching,
  MAX_GAP_MS,
  type OsrmResponse,
} from './matchRoute'

const T0 = Date.UTC(2026, 9, 15, 12, 0, 0)

function pos(i: number, over: Partial<Position> & { dt?: number } = {}): Position {
  const { dt = i * 60, ...rest } = over
  return {
    id: i,
    unitId: 1,
    time: new Date(T0 + dt * 1000).toISOString(),
    lat: -34.6 + i * 0.001,
    lng: -58.4 + i * 0.001,
    speedKmh: 10 * (i + 1),
    valid: true,
    ...rest,
  } as Position
}

const line = (n: number, over: (i: number) => Partial<Position & { dt: number }> = () => ({})) =>
  Array.from({ length: n }, (_, i) => pos(i, over(i)))

describe('prepareForMatching', () => {
  it('keeps the original index and the unix time in seconds', () => {
    const [seg] = prepareForMatching(line(3))
    expect(seg.map((p) => p.index)).toEqual([0, 1, 2])
    expect(seg[1].t).toBe(T0 / 1000 + 60)
    expect(seg[1].lng).toBeCloseTo(-58.399, 9)
    expect(seg[1].lat).toBeCloseTo(-34.599, 9)
  })

  it('drops invalid points', () => {
    const segs = prepareForMatching(line(4, (i) => (i === 1 ? { valid: false, dt: 20 } : { dt: i * 20 })))
    expect(segs).toHaveLength(1)
    expect(segs[0].map((p) => p.index)).toEqual([0, 2, 3])
  })

  it('keeps the first and the last point of a stationary run, each with its own timestamp', () => {
    const same = { lat: -34.6, lng: -58.4 }
    const [seg] = prepareForMatching([pos(0, same), pos(1, same), pos(2, same), pos(3)])
    expect(seg.map((p) => [p.index, p.t - T0 / 1000])).toEqual([
      [0, 0],
      [2, 120],
      [3, 180],
    ])
  })

  it('does not leave an artificial time gap after a stop', () => {
    const same = { lat: -34.6, lng: -58.4 }
    // parked for an hour (reports every 30 s), then it moves 10 s after the last report
    const stop = [pos(0, { ...same, dt: 0 }), pos(1, { ...same, dt: 30 }), pos(2, { ...same, dt: 3600 }), pos(3, { dt: 3610 })]
    const segs = prepareForMatching(stop)
    const last = segs.at(-1)!
    expect(last.map((p) => p.index)).toEqual([2, 3])
    expect(last[1].t - last[0].t).toBe(10)
  })

  it('keeps a run of two as two points', () => {
    const same = { lat: -34.6, lng: -58.4 }
    const [seg] = prepareForMatching([pos(0, same), pos(1, same), pos(2)])
    expect(seg.map((p) => p.index)).toEqual([0, 1, 2])
  })

  it('splits the route where the time gap is over MAX_GAP_MS', () => {
    const segs = prepareForMatching(line(5, (i) => ({ dt: i < 3 ? i * 10 : 3000 + i * 10 })))
    expect(segs.map((s) => s.map((p) => p.index))).toEqual([[0, 1, 2], [3, 4]])
  })

  it('does not split at exactly MAX_GAP_MS', () => {
    const segs = prepareForMatching(line(2, (i) => ({ dt: (i * MAX_GAP_MS) / 1000 })))
    expect(segs).toHaveLength(1)
  })

  it('drops points whose time is not a valid date', () => {
    const segs = prepareForMatching(line(4, (i) => (i === 1 ? { time: 'garbage' } : { dt: i * 20 })))
    expect(segs[0].map((p) => p.index)).toEqual([0, 2, 3])
  })

  it('returns nothing for empty input and drops one-point segments', () => {
    expect(prepareForMatching([])).toEqual([])
    expect(prepareForMatching(line(3, (i) => ({ dt: i * 5000 })))).toEqual([])
  })
})

describe('chunkSegment', () => {
  const seg = (n: number) => prepareForMatching(line(n, (i) => ({ dt: i })))[0]

  it('returns one chunk when it fits', () => {
    expect(chunkSegment(seg(100))).toHaveLength(1)
  })

  it('overlaps one point between chunks and never leaves a one-point tail', () => {
    const chunks = chunkSegment(seg(250), 100, 1)
    expect(chunks.map((c) => c.length)).toEqual([100, 100, 52])
    expect(chunks[0].at(-1)).toBe(chunks[1][0])
    expect(chunks[1].at(-1)).toBe(chunks[2][0])
    expect(chunks.at(-1)!.at(-1)!.index).toBe(249)
  })

  it('does not produce a one-point chunk when the last step lands one point short', () => {
    const chunks = chunkSegment(seg(199), 100, 1)
    expect(chunks.map((c) => c.length)).toEqual([100, 100])
  })

  it('honours a custom size', () => {
    expect(chunkSegment(seg(10), 4, 1).map((c) => c.map((p) => p.index))).toEqual([
      [0, 1, 2, 3],
      [3, 4, 5, 6],
      [6, 7, 8, 9],
    ])
  })
})

describe('buildMatchUrl', () => {
  it('writes lon,lat with 6 decimals and unix-second timestamps', () => {
    const [seg] = prepareForMatching(line(2))
    const url = buildMatchUrl(seg)
    expect(url).toBe(`/osrm/match/-58.400000,-34.600000;-58.399000,-34.599000?timestamps=${T0 / 1000};${T0 / 1000 + 60}`)
  })

  it('makes timestamps strictly increasing by bumping equal seconds', () => {
    const [seg] = prepareForMatching(line(4, (i) => ({ dt: [0, 0, 0, 5][i] })))
    const ts = new URL(buildMatchUrl(seg), 'http://x').searchParams.get('timestamps')!.split(';').map(Number)
    expect(ts).toEqual([T0 / 1000, T0 / 1000 + 1, T0 / 1000 + 2, T0 / 1000 + 5])
  })

  it('keeps the bumped timestamps increasing even when they overtake the next real one', () => {
    const [seg] = prepareForMatching(line(3, (i) => ({ dt: [0, 0, 1][i] })))
    const ts = new URL(buildMatchUrl(seg), 'http://x').searchParams.get('timestamps')!.split(';').map(Number)
    expect(ts[0]).toBeLessThan(ts[1])
    expect(ts[1]).toBeLessThan(ts[2])
  })
})

// A route of 4 points; OSRM geometry has an extra vertex between points 1 and 2
const P = line(4, (i) => ({ lat: 0, lng: i * 0.001, speedKmh: 10 * (i + 1) }))
const chunkOf = (positions: Position[]) => prepareForMatching(positions)[0]
const tp = (lng: number, m = 0, w = 0) => ({ location: [lng, 0.0001] as [number, number], matchings_index: m, waypoint_index: w })

const expectCoords = (actual: number[][], expected: number[][]) => {
  expect(actual).toHaveLength(expected.length)
  actual.forEach((c, i) => {
    expect(c[0]).toBeCloseTo(expected[i][0], 9)
    expect(c[1]).toBeCloseTo(expected[i][1], 9)
  })
}

describe('mergeMatchedGeometry', () => {
  const ok: OsrmResponse = {
    code: 'Ok',
    matchings: [
      {
        geometry: {
          coordinates: [
            [0, 0.0001],
            [0.001, 0.0001],
            [0.0015, 0.0002],
            [0.002, 0.0001],
            [0.003, 0.0001],
          ],
        },
      },
    ],
    tracepoints: [tp(0, 0, 0), tp(0.001, 0, 1), tp(0.002, 0, 2), tp(0.003, 0, 3)],
  }

  it('cuts the matched geometry per original pair and keeps each pair speed', () => {
    const merged = mergeMatchedGeometry(P, [{ chunk: chunkOf(P), response: ok }])
    expect(merged.segments).toEqual([
      { coords: [[0, 0.0001], [0.001, 0.0001]], speed: 20 },
      { coords: [[0.001, 0.0001], [0.0015, 0.0002], [0.002, 0.0001]], speed: 30 },
      { coords: [[0.002, 0.0001], [0.003, 0.0001]], speed: 40 },
    ])
    expect(merged.line).toEqual([[0, 0.0001], [0.001, 0.0001], [0.0015, 0.0002], [0.002, 0.0001], [0.003, 0.0001]])
  })

  it('bridges a null tracepoint with a straight line between the snapped neighbours, one piece per pair', () => {
    const response = { ...ok, tracepoints: [tp(0, 0, 0), tp(0.001, 0, 1), null, tp(0.003, 0, 2)] }
    const merged = mergeMatchedGeometry(P, [{ chunk: chunkOf(P), response }])
    expect(merged.segments[0].coords).toEqual([[0, 0.0001], [0.001, 0.0001]])
    expect(merged.segments.map((s) => s.speed)).toEqual([20, 30, 40])
    expectCoords(merged.segments[1].coords, [[0.001, 0.0001], [0.002, 0.0001]])
    expectCoords(merged.segments[2].coords, [[0.002, 0.0001], [0.003, 0.0001]])
  })

  it('bridges the two snapped points (not the raw ones) when a pair belongs to different matchings', () => {
    const response: OsrmResponse = {
      code: 'Ok',
      matchings: [
        { geometry: { coordinates: [[0, 0.0001], [0.001, 0.0001]] } },
        { geometry: { coordinates: [[0.002, 0.0001], [0.003, 0.0001]] } },
      ],
      tracepoints: [tp(0, 0, 0), tp(0.001, 0, 1), tp(0.002, 1, 0), tp(0.003, 1, 1)],
    }
    const merged = mergeMatchedGeometry(P, [{ chunk: chunkOf(P), response }])
    expect(merged.segments[0].coords).toEqual([[0, 0.0001], [0.001, 0.0001]])
    expect(merged.segments[1].coords).toEqual([[0.001, 0.0001], [0.002, 0.0001]])
    expect(merged.segments[2].coords).toEqual([[0.002, 0.0001], [0.003, 0.0001]])
  })

  it('bridges the pair between two segments (time gap) with the snapped ends of both chunks', () => {
    const pts = line(4, (i) => ({ lat: 0, lng: i * 0.001, dt: i < 2 ? i * 10 : 5000 + i * 10 }))
    const [a, b] = prepareForMatching(pts)
    const resp = (x: number, y: number): OsrmResponse => ({
      code: 'Ok',
      matchings: [{ geometry: { coordinates: [[x, 7], [y, 7]] } }],
      tracepoints: [
        { location: [x, 7], matchings_index: 0, waypoint_index: 0 },
        { location: [y, 7], matchings_index: 0, waypoint_index: 1 },
      ],
    })
    const merged = mergeMatchedGeometry(pts, [{ chunk: a, response: resp(0, 1) }, { chunk: b, response: resp(2, 3) }])
    expect(merged.segments.map((s) => s.coords)).toEqual([[[0, 7], [1, 7]], [[1, 7], [2, 7]], [[2, 7], [3, 7]]])
  })

  it('does not bridge towards a chunk that failed: the raw segment is kept', () => {
    const pts = line(4, (i) => ({ lat: 0, lng: i * 0.001, dt: i < 2 ? i * 10 : 5000 + i * 10 }))
    const [a, b] = prepareForMatching(pts)
    const resp: OsrmResponse = {
      code: 'Ok',
      matchings: [{ geometry: { coordinates: [[0, 7], [1, 7]] } }],
      tracepoints: [
        { location: [0, 7], matchings_index: 0, waypoint_index: 0 },
        { location: [1, 7], matchings_index: 0, waypoint_index: 1 },
      ],
    }
    const merged = mergeMatchedGeometry(pts, [{ chunk: a, response: resp }, { chunk: b, response: null }])
    expect(merged.segments[0].coords).toEqual([[0, 7], [1, 7]])
    expect(merged.segments[1].coords).toEqual([[0.001, 0], [0.002, 0]])
    expect(merged.segments[2].coords).toEqual([[0.002, 0], [0.003, 0]])
  })

  it('draws the raw line for a chunk that failed (null response)', () => {
    const merged = mergeMatchedGeometry(P, [{ chunk: chunkOf(P), response: null }])
    expect(merged.segments.map((s) => s.coords)).toEqual([
      [[0, 0], [0.001, 0]],
      [[0.001, 0], [0.002, 0]],
      [[0.002, 0], [0.003, 0]],
    ])
    expect(merged.line).toEqual([[0, 0], [0.001, 0], [0.002, 0], [0.003, 0]])
  })

  it('draws the raw line for a NoMatch response and when there are no chunks at all', () => {
    const noMatch = { code: 'NoMatch', matchings: [], tracepoints: [] } as OsrmResponse
    expect(mergeMatchedGeometry(P, [{ chunk: chunkOf(P), response: noMatch }]).segments[0].coords).toEqual([[0, 0], [0.001, 0]])
    expect(mergeMatchedGeometry(P, []).segments).toHaveLength(3)
  })

  it('bridges across invalid points and stationary runs between snapped points', () => {
    const pts = [pos(0, { dt: 0 }), pos(1, { valid: false, dt: 20 }), pos(2, { dt: 40 }), pos(3, { lat: pos(2).lat, lng: pos(2).lng, dt: 60 }), pos(4, { dt: 80 })]
    const [chunk] = prepareForMatching(pts)
    expect(chunk.map((p) => p.index)).toEqual([0, 2, 3, 4])
    const at = (x: number, w: number) => ({ location: [x, x] as [number, number], matchings_index: 0, waypoint_index: w })
    const response: OsrmResponse = {
      code: 'Ok',
      matchings: [{ geometry: { coordinates: [[1, 1], [2, 2], [3, 3]] } }],
      tracepoints: [at(1, 0), at(2, 1), at(2, 2), at(3, 3)],
    }
    const merged = mergeMatchedGeometry(pts, [{ chunk, response }])
    expect(merged.segments).toHaveLength(4)
    // 0-1 and 1-2 cross the invalid point: one straight line from snapped 0 to snapped 2, split in two
    expect(merged.segments[0].coords).toEqual([[1, 1], [1.5, 1.5]])
    expect(merged.segments[1].coords).toEqual([[1.5, 1.5], [2, 2]])
    // 2-3 is the stationary pair: zero length
    expect(merged.segments[2].coords).toEqual([[2, 2], [2, 2]])
    expect(merged.segments[3]).toEqual({ coords: [[2, 2], [3, 3]], speed: pts[4].speedKmh })
  })

  it('stitches overlapping chunks without repeating the shared pair or point', () => {
    const pts = line(5, (i) => ({ lat: 0, lng: i * 0.001 }))
    const chunks = chunkSegment(prepareForMatching(pts)[0], 3, 1) // [0,1,2] [2,3,4]
    const resp = (a: number, b: number, c: number): OsrmResponse => ({
      code: 'Ok',
      matchings: [{ geometry: { coordinates: [[a, 5], [b, 5], [c, 5]] } }],
      tracepoints: [tp(a, 0, 0), tp(b, 0, 1), tp(c, 0, 2)].map((t, i) => ({ ...t, location: [[a, b, c][i], 5] as [number, number] })),
    })
    const merged = mergeMatchedGeometry(pts, [
      { chunk: chunks[0], response: resp(0, 1, 2) },
      { chunk: chunks[1], response: resp(2, 3, 4) },
    ])
    expect(merged.segments.map((s) => s.coords)).toEqual([
      [[0, 5], [1, 5]],
      [[1, 5], [2, 5]],
      [[2, 5], [3, 5]],
      [[3, 5], [4, 5]],
    ])
    expect(merged.line).toEqual([[0, 5], [1, 5], [2, 5], [3, 5], [4, 5]])
  })

  it('handles a route that revisits the same street (loop) by searching forward only', () => {
    const pts = line(3, (i) => ({ lat: 0, lng: [0, 0.001, 0][i] }))
    const [chunk] = prepareForMatching(pts)
    const response: OsrmResponse = {
      code: 'Ok',
      matchings: [{ geometry: { coordinates: [[0, 1], [0.001, 1], [0, 1]] } }],
      tracepoints: [
        { location: [0, 1], matchings_index: 0, waypoint_index: 0 },
        { location: [0.001, 1], matchings_index: 0, waypoint_index: 1 },
        { location: [0, 1], matchings_index: 0, waypoint_index: 2 },
      ],
    }
    const merged = mergeMatchedGeometry(pts, [{ chunk, response }])
    expect(merged.segments.map((s) => s.coords)).toEqual([[[0, 1], [0.001, 1]], [[0.001, 1], [0, 1]]])
  })

  it('returns an empty drawing for fewer than two positions', () => {
    expect(mergeMatchedGeometry([], [])).toEqual({ line: [], segments: [] })
    expect(mergeMatchedGeometry([pos(0)], [])).toEqual({ line: [], segments: [] })
  })
})

describe('matchRoute', () => {
  const pts = line(250, (i) => ({ dt: i }))
  const echo = async (url: string): Promise<OsrmResponse> => {
    const coords = url.split('?')[0].replace('/osrm/match/', '').split(';').map((c) => c.split(',').map(Number) as [number, number])
    return {
      code: 'Ok',
      matchings: [{ geometry: { coordinates: coords } }],
      tracepoints: coords.map((c, i) => ({ location: c, matchings_index: 0, waypoint_index: i })),
    }
  }

  it('fetches every chunk and reports progress', async () => {
    const progress: [number, number][] = []
    const r = await matchRoute(pts, echo, { concurrency: 3, onProgress: (d, t) => progress.push([d, t]) })
    expect(r.total).toBe(3)
    expect(r.failed).toBe(0)
    expect(r.geometry!.segments).toHaveLength(249)
    expect(progress.at(-1)).toEqual([3, 3])
  })

  it('keeps the raw segments for the chunks that fail and counts them', async () => {
    let n = 0
    const r = await matchRoute(pts, async (url) => {
      if (++n === 2) throw new Error('429')
      return echo(url)
    }, { concurrency: 1 })
    expect(r.failed).toBe(1)
    expect(r.total).toBe(3)
    expect(r.geometry!.segments).toHaveLength(249)
  })

  it('never runs more than `concurrency` requests at once', async () => {
    let running = 0
    let peak = 0
    await matchRoute(pts, async (url) => {
      peak = Math.max(peak, ++running)
      await new Promise((r) => setTimeout(r, 2))
      running--
      return echo(url)
    }, { concurrency: 2, minIntervalMs: 0 })
    expect(peak).toBe(2)
  })

  it('has no geometry when there is nothing to match', async () => {
    const r = await matchRoute([pos(0)], echo, { concurrency: 3 })
    expect(r).toEqual({ geometry: null, total: 0, failed: 0 })
  })

  it('stops launching requests once aborted', async () => {
    const ctrl = new AbortController()
    let calls = 0
    const r = matchRoute(pts, async (url) => {
      if (++calls === 1) ctrl.abort()
      return echo(url)
    }, { concurrency: 1, signal: ctrl.signal })
    await expect(r).rejects.toThrow(/abort/i)
    expect(calls).toBe(1)
  })
})

describe('mergeMatchedGeometry on a real OSRM response', () => {
  const positions = fixture.positions as unknown as Position[]
  const response = fixture.response as unknown as OsrmResponse
  const [chunk] = prepareForMatching(positions)
  const merged = mergeMatchedGeometry(positions, [{ chunk, response }])
  const snapped = response.tracepoints!.map((t) => t!.location)

  it('the fixture is one chunk that covers every point (the response lines up with the request)', () => {
    expect(chunk).toHaveLength(positions.length)
    expect(response.tracepoints).toHaveLength(positions.length)
    expect(response.matchings!.length).toBeGreaterThan(1)
  })

  it('draws one segment per pair of points, with the speed of the pair', () => {
    expect(merged.segments).toHaveLength(positions.length - 1)
    merged.segments.forEach((s, i) => expect(s.speed).toBe(positions[i + 1].speedKmh))
  })

  it('falls back to the raw straight segment for at most 15% of the pairs', () => {
    const raw = merged.segments.filter(
      (s, i) => s.coords.length === 2 && s.coords[0][0] === positions[i].lng && s.coords[0][1] === positions[i].lat && s.coords[1][0] === positions[i + 1].lng && s.coords[1][1] === positions[i + 1].lat,
    )
    expect(raw.length / merged.segments.length).toBeLessThanOrEqual(0.15)
  })

  it('every segment starts and ends on the snapped tracepoints and the line is continuous', () => {
    const near = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1])
    merged.segments.forEach((s, i) => {
      expect(near(s.coords[0], snapped[i])).toBeLessThan(1e-6)
      expect(near(s.coords.at(-1)!, snapped[i + 1])).toBeLessThan(1e-6)
    })
    expect(merged.line.length).toBeGreaterThan(positions.length)
  })
})

describe('createChunkCache', () => {
  const res = (code: string): OsrmResponse => ({ code })

  it('returns what was stored and evicts the least recently used entry past the cap', () => {
    const cache = createChunkCache(2)
    cache.set('a', res('a'))
    cache.set('b', res('b'))
    expect(cache.get('a')).toEqual(res('a')) // a is now the most recent
    cache.set('c', res('c'))
    expect(cache.get('b')).toBeUndefined()
    expect(cache.get('a')).toBeDefined()
    expect(cache.get('c')).toBeDefined()
  })
})

describe('matchRoute: cache, pacing and partial failures', () => {
  const pts = line(250, (i) => ({ dt: i }))
  const echo = async (url: string): Promise<OsrmResponse> => {
    const coords = url.split('?')[0].replace('/osrm/match/', '').split(';').map((c) => c.split(',').map(Number) as [number, number])
    return {
      code: 'Ok',
      matchings: [{ geometry: { coordinates: coords } }],
      tracepoints: coords.map((c, i) => ({ location: c, matchings_index: 0, waypoint_index: i })),
    }
  }

  it('only asks again for the chunks that failed when the cache is reused', async () => {
    const cache = createChunkCache()
    let n = 0
    const first = await matchRoute(pts, async (url) => {
      if (++n === 2) throw new Error('boom')
      return echo(url)
    }, { concurrency: 1, cache })
    expect(first.failed).toBe(1)
    const urls: string[] = []
    const second = await matchRoute(pts, async (url) => {
      urls.push(url)
      return echo(url)
    }, { concurrency: 1, cache })
    expect(urls).toHaveLength(1)
    expect(second.failed).toBe(0)
  })

  it('spaces the requests by at least the minimum interval', async () => {
    const starts: number[] = []
    await matchRoute(pts, async (url) => {
      starts.push(performance.now())
      return echo(url)
    }, { concurrency: 3, minIntervalMs: 30 })
    expect(starts).toHaveLength(3)
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(25)
    expect(starts[2] - starts[1]).toBeGreaterThanOrEqual(25)
  })

  it('counts a non-Ok answer as failed', async () => {
    const r = await matchRoute(pts, async () => ({ code: 'NoMatch' }), { concurrency: 3 })
    expect(r.failed).toBe(3)
  })
})
