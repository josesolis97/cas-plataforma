import { describe, expect, it } from 'vitest'
import { sectionedOptions } from './sourceOptions'

const other = { value: '__other', label: 'Otro atributo…' }

describe('sectionedOptions', () => {
  it('keeps lead first, non-empty sections in order with their headers, and the tail last', () => {
    const lead = { value: '', label: 'Automático (x)' }
    const out = sectionedOptions(lead, [
      { label: 'A', options: [{ value: 'a', label: 'a = 1' }] },
      { label: 'B', options: [] },
      { label: 'C', options: [{ value: 'c', label: 'c = 2' }] },
    ], other)
    expect(out).toEqual([
      { options: [lead] },
      { label: 'A', options: [{ value: 'a', label: 'a = 1' }] },
      { label: 'C', options: [{ value: 'c', label: 'c = 2' }] },
      { options: [other] },
    ])
  })

  it('omits the lead when there is none', () => {
    expect(sectionedOptions(null, [], other)).toEqual([{ options: [other] }])
  })
})
