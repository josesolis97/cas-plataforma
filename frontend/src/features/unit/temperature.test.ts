import { describe, expect, it } from 'vitest'
import type { Position, Unit } from '@/api'
import { hasTemperatureSensor, routeTemperature, summarizeTemperature, temperatureLabel, temperatureProfile, tempText } from './temperature'

const unit = (attributes: Record<string, unknown> = {}) => ({ attributes }) as unknown as Unit
const pos = (temp1: number | null, attributes: Record<string, unknown> = {}) => ({ temp1, attributes }) as unknown as Position

describe('shared temperature helpers', () => {
  it('reads temperatures and detects the sensor', () => {
    expect(routeTemperature(unit(), pos(4))).toBe(4)
    expect(hasTemperatureSensor(unit(), [pos(null)])).toBe(false)
    expect(hasTemperatureSensor(unit(), [pos(3)])).toBe(true)
    expect(hasTemperatureSensor(unit({ 'gauge.temp.source': 'io1' }), [])).toBe(true)
  })

  it('summarizes any list of items with a temp field', () => {
    expect(summarizeTemperature([{ temp: 2 }, { temp: null }, { temp: 4 }])).toEqual({ min: 2, max: 4, avg: 3, readings: 2, positions: 3 })
    expect(summarizeTemperature([{ temp: null }])).toBeNull()
  })

  it('labels a reading with unit, or "Sin lectura"', () => {
    expect(temperatureLabel(4.2)).toBe('4,2 °C')
    expect(temperatureLabel(0)).toBe('0,0 °C')
    expect(temperatureLabel(null)).toBe('Sin lectura')
    expect(tempText(null)).toBe('Sin lectura')
  })
})

describe('temperatureProfile', () => {
  it('handles more readings than the engine accepts as call arguments', () => {
    const values = Array.from({ length: 300_000 }, (_, i) => (i % 100) - 20)
    const profile = temperatureProfile(values, 300, 80)
    expect(profile?.min).toBe(-20)
    expect(profile?.max).toBe(79)
  })

  it('is null without readings', () => {
    expect(temperatureProfile([null, null], 100, 50)).toBeNull()
    expect(temperatureProfile([], 100, 50)).toBeNull()
  })

  it('scales to the min/max of the readings and breaks the line at gaps', () => {
    const p = temperatureProfile([0, 10, null, 5], 90, 40)!
    expect(p.min).toBe(0)
    expect(p.max).toBe(10)
    // 4 points on x = 0, 30, 60, 90; the gap at x = 60 starts a new segment
    expect(p.path).toBe('M0.0,36.0L30.0,4.0M90.0,20.0L90.0,20.0')
  })

  it('draws a flat line in the middle when every reading is equal', () => {
    const p = temperatureProfile([5, 5], 100, 40)!
    expect(p.path).toBe('M0.0,20.0L100.0,20.0')
    expect(p.min).toBe(5)
    expect(p.max).toBe(5)
  })

  it('keeps a single reading visible', () => {
    expect(temperatureProfile([null, 7], 100, 40)!.path).toBe('M100.0,20.0L100.0,20.0')
  })
})
