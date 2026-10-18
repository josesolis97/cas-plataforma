import { describe, expect, it } from 'vitest'
import { mergeDevice } from './device'
import type { TraccarDevice } from './mappers'

const device: TraccarDevice = {
  id: 7,
  name: 'Camión 1',
  uniqueId: 'abc',
  status: 'online',
  lastUpdate: null,
  positionId: 3,
  groupId: 2,
  phone: '123',
  model: null,
  category: 'truck',
  disabled: false,
  attributes: { odometer: 10, nested: { a: 1 } },
}

describe('mergeDevice', () => {
  it('changes only groupId', () => {
    expect(mergeDevice(device, { groupId: 9 })).toEqual({ ...device, groupId: 9 })
  })

  it('maps null to 0 (no group)', () => {
    expect(mergeDevice(device, { groupId: null }).groupId).toBe(0)
  })

  it('keeps attributes untouched and does not mutate the input', () => {
    const merged = mergeDevice(device, { groupId: 9 })
    expect(merged.attributes).toBe(device.attributes)
    expect(device.groupId).toBe(2)
  })
})
