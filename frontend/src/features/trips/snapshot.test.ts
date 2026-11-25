import { describe, expect, it } from 'vitest'
import { LEGACY_STOPS_TEXT, readStops, type StopsSection } from './snapshot'

const section: StopsSection = {
  minDwellMinutes: 5,
  mergeGapMinutes: 10,
  outOfSequence: [2],
  items: [
    {
      stopId: 1, position: 0, geofenceId: 9, name: 'Depósito', status: 'visited', firstArrival: '2026-11-24T10:00:00.000Z', lastDeparture: '2026-11-24T10:30:00.000Z',
      visitCount: 1, totalDwellMinutes: 30, arrivalClipped: false, departureClipped: false, outOfSequence: false,
      visits: [{ arrival: '2026-11-24T10:00:00.000Z', departure: '2026-11-24T10:30:00.000Z', dwellMinutes: 30, arrivalClipped: false, departureClipped: false }],
      temp: { segments: 3, min: 2, max: 5, avg: 3.5, gapMinutes: 0 }, linkedRemitoIds: [7],
    },
  ],
}

describe('readStops', () => {
  it('returns the stops section of a v2 snapshot as stored', () => {
    const view = readStops({ summary: {}, lines: [], stops: section }, 2)
    expect(view).toEqual({ legacy: false, section })
  })

  it('returns { legacy: true } for a v1 snapshot, even if it carries a stops key: v1 never has a plan to show', () => {
    expect(readStops({ summary: {}, lines: [] }, 1)).toEqual({ legacy: true })
    expect(readStops({ summary: {}, lines: [], stops: section }, 1)).toEqual({ legacy: true })
  })

  it('returns { legacy: true } when a v2 snapshot has no usable stops section, never recomputing one', () => {
    expect(readStops({ summary: {}, lines: [] }, 2)).toEqual({ legacy: true })
    expect(readStops({ stops: null }, 2)).toEqual({ legacy: true })
    expect(readStops({ stops: { items: 'x' } }, 2)).toEqual({ legacy: true })
  })

  it('returns { legacy: true } for an open trip (no snapshot) or garbage', () => {
    expect(readStops(null, null)).toEqual({ legacy: true })
    expect(readStops(undefined, 2)).toEqual({ legacy: true })
    expect(readStops('x', 2)).toEqual({ legacy: true })
  })

  it('keeps an empty v2 section: the trip had no stops, which is not the same as legacy', () => {
    const empty = { minDwellMinutes: 5, mergeGapMinutes: 10, outOfSequence: [], items: [] }
    expect(readStops({ stops: empty }, 2)).toEqual({ legacy: false, section: empty })
  })

  it('accepts newer versions that still carry the section', () => {
    expect(readStops({ stops: section }, 3)).toEqual({ legacy: false, section })
  })

  it('drops null items from a v2 section and flags the view as partial instead of crashing', () => {
    const view = readStops({ stops: { ...section, items: [null, section.items[0], 'x', 3] } }, 2)
    expect(view).toEqual({ legacy: false, partial: true, section: { ...section, items: [section.items[0]] } })
  })

  it('drops items with a missing or mistyped field and flags the view as partial', () => {
    const { name: _name, ...noName } = section.items[0]!
    const noVisits = { ...section.items[0]!, visits: undefined }
    const badStatus = { ...section.items[0]!, status: 5 }
    const view = readStops({ stops: { ...section, items: [noName, noVisits, badStatus, section.items[0]] } }, 2)
    expect(view).toEqual({ legacy: false, partial: true, section: { ...section, items: [section.items[0]] } })
  })

  it('does not flag partial when every item is well formed, and keeps an unknown status string', () => {
    expect(readStops({ stops: section }, 2)).not.toHaveProperty('partial')
    const odd = { ...section.items[0]!, status: 'something_new' }
    expect(readStops({ stops: { ...section, items: [odd] } }, 2)).toEqual({ legacy: false, section: { ...section, items: [odd] } })
  })

  it('has the Spanish text the UI shows for legacy trips', () => {
    expect(LEGACY_STOPS_TEXT).toBe('Sin paradas registradas')
  })
})
