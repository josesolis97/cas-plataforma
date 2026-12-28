import { describe, expect, it } from 'vitest'
import type { Position, Unit } from '@/api'
import { unitState } from './status'

const unit = { status: 'online', lastUpdate: '2026-12-28T14:52:00Z' } as Unit
const at = (p: Partial<Position>) => ({ speedKmh: 0, ignition: null, motion: null, ...p }) as Position
const now = Date.parse('2026-12-28T14:52:30Z')

describe('unitState', () => {
  it('is idle with ignition on and no speed, even if the accelerometer reports motion', () => {
    expect(unitState(unit, at({ ignition: true, motion: true }), now)).toBe('idle')
    expect(unitState(unit, at({ ignition: true, motion: false }), now)).toBe('idle')
    expect(unitState(unit, at({ ignition: true, motion: true, speedKmh: 2.9 }), now)).toBe('idle')
  })

  it('keeps moving, stopped and offline', () => {
    expect(unitState(unit, at({ ignition: true, motion: true, speedKmh: 3 }), now)).toBe('moving')
    expect(unitState(unit, at({ ignition: null, motion: true }), now)).toBe('moving')
    expect(unitState(unit, at({ ignition: false, motion: false }), now)).toBe('stopped')
    expect(unitState({ ...unit, status: 'offline', lastUpdate: null }, at({ ignition: true }), now)).toBe('offline')
  })
})
