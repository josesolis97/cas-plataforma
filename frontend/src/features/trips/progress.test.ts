import { describe, expect, it } from 'vitest'
import { dayjs } from '@/lib/format'
import { detailRefetchInterval, listRefetchInterval, PROGRESS_REFETCH_MS, rowStopsText, stopStateText, visitText } from './progress'
import type { StopProgressEntry, Trip, TripListItem } from './service'

const hm = (iso: string) => dayjs(iso).format('HH:mm')
const A = '2026-03-01T10:05:00.000Z'
const B = '2026-03-01T11:40:00.000Z'

const item = (over: Partial<TripListItem> = {}): TripListItem =>
  ({ id: 1, deviceName: 'Camión 1', closedAt: null, stopCount: 5, remitoCount: 0, stopProgress: { completed: 2, total: 5 }, ...over }) as TripListItem
const entry = (over: Partial<StopProgressEntry> = {}): StopProgressEntry => ({
  stopId: 1, status: 'pending', supported: true, arrivalAt: null, arrivalClipped: false, departureAt: null, extraVisits: [], ...over,
})
const trip = (over: Partial<Trip> = {}): Trip => ({ id: 1, closedAt: null, stops: [{ id: 1 }], stopProgress: null, ...over }) as unknown as Trip

describe('rowStopsText', () => {
  it('says "X de N paradas terminadas" for an open trip with progress (S25)', () => {
    expect(rowStopsText(item())).toBe('2 de 5 paradas terminadas')
    expect(rowStopsText(item({ stopCount: 1, stopProgress: { completed: 1, total: 1 } }))).toBe('1 de 1 paradas terminadas')
  })

  it('shows the planned count and "progreso no disponible" when an open trip has no progress (S26)', () => {
    expect(rowStopsText(item({ stopProgress: null }))).toBe('5 paradas · progreso no disponible')
    expect(rowStopsText(item({ stopCount: 1, stopProgress: null }))).toBe('1 parada · progreso no disponible')
  })

  it('keeps the plain count for closed trips and for open trips without stops', () => {
    expect(rowStopsText(item({ closedAt: '2026-03-01T12:00:00.000Z', stopProgress: null }))).toBe('5 paradas')
    expect(rowStopsText(item({ stopCount: 0, stopProgress: null }))).toBe('0 paradas')
  })

  it('tolerates a response without the field (older service)', () => {
    const { stopProgress: _drop, ...legacy } = item()
    expect(rowStopsText(legacy as TripListItem)).toBe('5 paradas · progreso no disponible')
  })
})

describe('stopStateText', () => {
  it('labels pending, inside and completed with their times (S27)', () => {
    expect(stopStateText(entry())).toBe('Pendiente')
    expect(stopStateText(entry({ status: 'inside', arrivalAt: A }))).toBe(`En la parada (desde ${hm(A)})`)
    expect(stopStateText(entry({ status: 'completed', arrivalAt: A, departureAt: B }))).toBe(`Terminada (${hm(A)} - ${hm(B)})`)
  })

  it('does not invent an arrival time when the unit was already inside at the start', () => {
    expect(stopStateText(entry({ status: 'inside', arrivalAt: A, arrivalClipped: true }))).toBe('En la parada (desde antes del inicio)')
    expect(stopStateText(entry({ status: 'completed', arrivalAt: A, arrivalClipped: true, departureAt: B }))).toBe(`Terminada (antes del inicio - ${hm(B)})`)
  })

  it('falls back to the bare label when a time is missing', () => {
    expect(stopStateText(entry({ status: 'inside' }))).toBe('En la parada')
    expect(stopStateText(entry({ status: 'completed' }))).toBe('Terminada')
  })
})

describe('visitText', () => {
  it('shows a closed range or an open one, with no email wording (S28)', () => {
    expect(visitText({ arrivalAt: A, departureAt: B })).toBe(`${hm(A)} - ${hm(B)}`)
    expect(visitText({ arrivalAt: A, departureAt: null })).toBe(`desde ${hm(A)}`)
  })
})

describe('refetch intervals (R-U5, S29)', () => {
  it('polls the list every 60 s only while an open trip with stops is shown', () => {
    expect(PROGRESS_REFETCH_MS).toBe(60_000)
    expect(listRefetchInterval({ trips: [item()] })).toBe(60_000)
    expect(listRefetchInterval({ trips: [item({ stopProgress: null })] })).toBe(60_000)
    expect(listRefetchInterval({ trips: [item({ closedAt: 'x', stopProgress: null }), item({ id: 2 })] })).toBe(60_000)
  })

  it('does not poll closed trips, trips without stops, or while there is no data', () => {
    expect(listRefetchInterval({ trips: [item({ closedAt: 'x', stopProgress: null })] })).toBe(false)
    expect(listRefetchInterval({ trips: [item({ stopCount: 0, stopProgress: null })] })).toBe(false)
    expect(listRefetchInterval({ trips: [] })).toBe(false)
    expect(listRefetchInterval(undefined)).toBe(false)
  })

  it('polls the detail only for an open trip with planned stops', () => {
    expect(detailRefetchInterval({ trip: trip() })).toBe(60_000)
    expect(detailRefetchInterval({ trip: trip({ closedAt: 'x' }) })).toBe(false)
    expect(detailRefetchInterval({ trip: trip({ stops: [] }) })).toBe(false)
    expect(detailRefetchInterval(undefined)).toBe(false)
  })
})
