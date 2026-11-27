import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import type { TripListItem } from './service'
import { TripRow } from './TripsPage'

const trip = (over: Partial<TripListItem> = {}): TripListItem =>
  ({ id: 1, deviceId: 5, deviceName: 'Camión 1', startedAt: '2026-03-01T10:00:00.000Z', closedAt: null, verdict: null, remitoCount: 1, stopCount: 5, stopProgress: { completed: 2, total: 5 }, ...over }) as TripListItem
const render = (t: TripListItem) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <ul>
        <TripRow trip={t} />
      </ul>
    </MemoryRouter>,
  )

describe('TripRow stop progress', () => {
  it('shows "2 de 5 paradas terminadas" for an open trip with progress (S25)', () => {
    const html = render(trip())
    expect(html).toContain('2 de 5 paradas terminadas')
    expect(html).toContain('1 remito')
  })

  it('shows the planned count and "no disponible" without an error when progress is unavailable (S26)', () => {
    const html = render(trip({ stopProgress: null }))
    expect(html).toContain('5 paradas')
    expect(html).toContain('progreso no disponible')
    expect(html).not.toContain('role="alert"')
  })

  it('keeps the plain count for a closed trip', () => {
    const html = render(trip({ closedAt: '2026-03-01T14:00:00.000Z', verdict: 'compliant', stopProgress: null }))
    expect(html).toContain('5 paradas')
    expect(html).not.toContain('terminadas')
    expect(html).not.toContain('no disponible')
  })
})
