import { describe, expect, it } from 'vitest'
import type { Position } from '@/api'
import { summarize } from './summary'

const T = Date.parse('2026-12-28T12:00:00Z')
const MIN = 60_000
const at = (min: number, p: Partial<Position>) =>
  ({
    time: new Date(T + min * MIN).toISOString(),
    lat: -34.6,
    lng: -58.4,
    valid: true,
    speedKmh: 0,
    ignition: true,
    motion: true,
    odometerSource: null,
    totalDistanceKm: null,
    ...p,
  }) as Position

describe('summarize', () => {
  it('counts idling as stopped even if the accelerometer reports motion', () => {
    const s = summarize([
      at(0, { speedKmh: 30, odometerSource: 'device', totalDistanceKm: 100 }),
      at(4, {}),
      at(8, {}),
      at(12, { speedKmh: 30 }),
      at(14, { ignition: false, motion: false, odometerSource: 'device', totalDistanceKm: 103 }),
    ])
    expect(s.movingMs).toBe(6 * MIN)
    expect(s.idleMs).toBe(8 * MIN)
    expect(s.durationMs).toBe(14 * MIN)
    expect(s.distanceKm).toBe(3)
    expect(s.avgMovingSpeedKmh).toBeCloseTo(30)
  })

  it('does not add the GPS drift of an idling vehicle to the distance', () => {
    expect(summarize([at(0, {}), at(1, { lat: -34.601 }), at(2, { lat: -34.6 })]).distanceKm).toBe(0)
  })

  it('does not count long gaps as moving or idling', () => {
    const s = summarize([at(0, { speedKmh: 30 }), at(11, {}), at(17, {})])
    expect([s.movingMs, s.idleMs]).toEqual([0, 0])
  })

  it('keeps the motion of devices without ignition', () => {
    expect(summarize([at(0, { ignition: null }), at(3, { ignition: null })]).movingMs).toBe(3 * MIN)
  })
})
