import { describe, expect, it } from 'vitest'
import type { Driver } from '@/api'
import {
  afterDriverChangeInvalidations,
  afterDriverDeleteInvalidations,
  deleteDriverCopy,
  driverOptions,
  driverSelection,
  sortDrivers,
  validateDriverName,
} from './driverRules'

const d = (id: number, name: string): Driver => ({ id, name })

describe('driverSelection', () => {
  it('shows the lowest id when several drivers are linked', () => {
    expect(driverSelection([9, 3, 5])).toBe(3)
  })
  it('is null when nothing is linked', () => {
    expect(driverSelection([])).toBeNull()
  })
})

describe('validateDriverName', () => {
  const all = [d(1, 'Ana'), d(2, 'Luis')]
  it('rejects blank names', () => {
    expect(validateDriverName('  ', all)).toMatch(/nombre/)
  })
  it('rejects names over 128 chars', () => {
    expect(validateDriverName('x'.repeat(129), all)).toMatch(/128/)
  })
  it('rejects a duplicate ignoring case, but not the driver itself', () => {
    expect(validateDriverName(' ana ', all)).toMatch(/Ya existe/)
    expect(validateDriverName('ANA', all, 1)).toBeNull()
  })
  it('accepts a new name', () => {
    expect(validateDriverName('Marta', all)).toBeNull()
  })
})

describe('sortDrivers / driverOptions', () => {
  const all = [d(1, 'Zoe'), d(2, 'álvaro'), d(3, 'Beto')]
  it('sorts by name in Spanish without mutating', () => {
    expect(sortDrivers(all).map((x) => x.id)).toEqual([2, 3, 1])
    expect(all[0].id).toBe(1)
  })
  it('puts "Sin conductor" first', () => {
    const o = driverOptions(all)
    expect(o[0]).toEqual({ value: '', label: 'Sin conductor' })
    expect(o.slice(1).map((x) => x.value)).toEqual(['2', '3', '1'])
  })
})

describe('copy and invalidations', () => {
  it('warns that deleting affects every user and vehicle', () => {
    const t = deleteDriverCopy('Ana')
    expect(t).toContain('«Ana»')
    expect(t).toMatch(/todos los usuarios/)
    expect(t).toMatch(/vehículos/)
    expect(t).not.toMatch(/traccar/i)
  })
  it('a vehicle driver change invalidates the exact keys', () => {
    expect(afterDriverChangeInvalidations(4)).toEqual([['drivers'], ['unit-drivers', 4]])
  })
  it('deleting a driver refreshes the list and every vehicle link', () => {
    expect(afterDriverDeleteInvalidations()).toEqual([['drivers'], ['unit-drivers']])
  })
})
