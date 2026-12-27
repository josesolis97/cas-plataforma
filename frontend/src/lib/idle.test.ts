import { describe, expect, it } from 'vitest'
import type { Group } from '@/api'
import { eventLabel } from './format'
import { idleMinutesFor } from './idle'

const groups: Group[] = [
  { id: 96, name: 'Normed SA', parentId: null, idleMinutes: 10 },
  { id: 97, name: 'Normed / Base', parentId: 96 },
  { id: 98, name: 'Propio', parentId: 96, idleMinutes: 15 },
  { id: 99, name: 'Otro cliente', parentId: null },
]

describe('idleMinutesFor', () => {
  it('uses the unit group or its closest ancestor with the control on', () => {
    expect(idleMinutesFor(96, groups)).toBe(10)
    expect(idleMinutesFor(97, groups)).toBe(10)
    expect(idleMinutesFor(98, groups)).toBe(15)
    expect(idleMinutesFor(99, groups)).toBeUndefined()
    expect(idleMinutesFor(null, groups)).toBeUndefined()
    expect(idleMinutesFor(96, undefined)).toBeUndefined()
  })

  it('stops on a parent cycle', () => {
    const loop: Group[] = [
      { id: 1, name: 'A', parentId: 2 },
      { id: 2, name: 'B', parentId: 1 },
    ]
    expect(idleMinutesFor(1, loop)).toBeUndefined()
  })
})

describe('eventLabel for the idle alarm', () => {
  it('reads as engine on without movement, with the minutes when known', () => {
    expect(eventLabel('alarm', { alarm: 'idle' }, { idleMinutes: 10 })).toBe('Motor encendido sin movimiento hace más de 10 min')
    expect(eventLabel('alarm', { alarm: 'idle' })).toBe('Motor encendido sin movimiento')
    expect(eventLabel('alarm', { alarm: 'sos' })).toBe('Alarma: SOS')
  })
})
