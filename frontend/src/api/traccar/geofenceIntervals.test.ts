import { describe, expect, it } from 'vitest'
import { geofenceIntervalQueries, GEOFENCE_INTERVALS_CHUNK } from './geofenceIntervals'
import { toGeofenceInterval } from './mappers'

const from = new Date('2026-03-01T00:00:00Z')
const to = new Date('2026-03-02T00:00:00Z')
const ids = (n: number) => Array.from({ length: n }, (_, i) => i + 1)
const parse = (q: string) => new URLSearchParams(q)

describe('geofenceIntervalQueries', () => {
  it('asks a group in a single request with groupId and no deviceId', () => {
    const queries = geofenceIntervalQueries({ groupId: 7 }, from, to)
    expect(queries).toHaveLength(1)
    const q = parse(queries[0])
    expect(q.getAll('groupId')).toEqual(['7'])
    expect(q.has('deviceId')).toBe(false)
    expect(q.get('from')).toBe(from.toISOString())
    expect(q.get('to')).toBe(to.toISOString())
  })

  it('asks a single unit with deviceId', () => {
    const [query] = geofenceIntervalQueries({ unitIds: [4] }, from, to)
    expect(parse(query).getAll('deviceId')).toEqual(['4'])
  })

  it('splits many units in chunks', () => {
    const queries = geofenceIntervalQueries({ unitIds: ids(GEOFENCE_INTERVALS_CHUNK * 2 + 20) }, from, to)
    expect(queries.map((q) => parse(q).getAll('deviceId').length)).toEqual([
      GEOFENCE_INTERVALS_CHUNK,
      GEOFENCE_INTERVALS_CHUNK,
      20,
    ])
  })

  it('makes no request without units', () => {
    expect(geofenceIntervalQueries({ unitIds: [] }, from, to)).toEqual([])
  })

  it('adds geofenceId only when a geofence is filtered', () => {
    const [none] = geofenceIntervalQueries({ unitIds: [1] }, from, to)
    const [one] = geofenceIntervalQueries({ unitIds: [1] }, from, to, 9)
    expect(parse(none).has('geofenceId')).toBe(false)
    expect(parse(one).getAll('geofenceId')).toEqual(['9'])
  })
})

describe('toGeofenceInterval', () => {
  const raw = {
    deviceId: 3,
    deviceName: 'X',
    geofenceId: 5,
    startTime: '2026-03-01T10:00:00.000+00:00',
    endTime: '2026-03-01T11:00:00.000+00:00' as string | null | undefined,
  }

  it('maps ids and dates', () => {
    expect(toGeofenceInterval(raw)).toEqual({
      unitId: 3,
      geofenceId: 5,
      start: new Date('2026-03-01T10:00:00Z'),
      end: new Date('2026-03-01T11:00:00Z'),
    })
  })

  it('keeps a null, missing or invalid endTime as null (still inside)', () => {
    expect(toGeofenceInterval({ ...raw, endTime: null })?.end).toBeNull()
    expect(toGeofenceInterval({ ...raw, endTime: undefined })?.end).toBeNull()
    expect(toGeofenceInterval({ ...raw, endTime: 'basura' })?.end).toBeNull()
  })

  it('drops an interval without a usable start', () => {
    expect(toGeofenceInterval({ ...raw, startTime: null as unknown as string })).toBeNull()
    expect(toGeofenceInterval({ ...raw, startTime: 'x' })).toBeNull()
  })
})
