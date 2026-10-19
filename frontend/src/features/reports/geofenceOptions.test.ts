import { describe, expect, it } from 'vitest'
import { geofenceOptions } from './geofenceOptions'

describe('geofenceOptions', () => {
  it('starts with "all" and keeps the given order with the id as value', () => {
    expect(geofenceOptions([{ id: 7, name: 'Bodega' }, { id: 3, name: 'Puerto' }])).toEqual([
      { options: [{ value: 'all', label: 'Todas las geocercas' }, { value: '7', label: 'Bodega' }, { value: '3', label: 'Puerto' }] },
    ])
  })
})
