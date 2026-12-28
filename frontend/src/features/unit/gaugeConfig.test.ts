import { describe, expect, it } from 'vitest'
import type { Position, Unit } from '@/api'
import { gaugeUnit, EMPTY_GAUGE_CONFIG, tempReading } from './gaugeConfig'

const unit = (attributes: Record<string, unknown> = {}) => ({ attributes }) as unknown as Unit
const pos = (temp1: number | null, attributes: Record<string, unknown> = {}) => ({ temp1, attributes }) as unknown as Position

describe('tempReading', () => {
  it('first bar falls back to temp1 when no source is chosen', () => {
    expect(tempReading(unit(), pos(4))?.celsius).toBe(4)
    expect(tempReading(unit(), pos(4))?.label).toBe('Temp. 1')
  })

  it('second bar stays hidden until a source is chosen, even if the unit reports temp2', () => {
    expect(tempReading(unit(), pos(4, { temp2: 9 }), 'temp2')).toBeNull()
  })

  it('second bar reads its own source, label and scale, independent of the first', () => {
    const u = unit({
      'gauge.temp.source': 'eyeTemp1',
      'gauge.temp2.source': 'eyeTemp2',
      'gauge.temp2.label': 'Temp. EYE 2',
      'gauge.temp2.min': -30,
      'gauge.temp2.max': 15,
    })
    const p = pos(null, { eyeTemp1: 28.19, eyeTemp2: 32.9 })
    expect(tempReading(u, p)).toEqual({ label: 'Temp. 1', celsius: 28.19, min: -30, max: 80 })
    expect(tempReading(u, p, 'temp2')).toEqual({ label: 'Temp. EYE 2', celsius: 32.9, min: -30, max: 15 })
  })

  it('second bar can be hidden and shows nothing without a reading', () => {
    expect(tempReading(unit({ 'gauge.temp2.source': 'eyeTemp2', 'gauge.temp2.hidden': true }), pos(null, { eyeTemp2: 5 }), 'temp2')).toBeNull()
    expect(tempReading(unit({ 'gauge.temp2.source': 'eyeTemp2' }), pos(null), 'temp2')).toBeNull()
  })

  it('both bars are in °C', () => {
    expect(gaugeUnit('temp2', EMPTY_GAUGE_CONFIG, 'eyeTemp2')).toBe('°C')
  })
})
