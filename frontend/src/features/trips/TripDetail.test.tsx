import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { TripsError } from './errors'
import { CloseFailure } from './CloseFailure'
import { canEditTrip, closeDialogOpen } from './closeFlow'
import { TripDetail } from './TripDetail'
import type { Trip } from './service'
import { LEGACY_STOPS_TEXT, PARTIAL_STOPS_TEXT } from './snapshot'

const base: Trip = {
  id: 1, deviceId: 5, startedAt: '2026-03-01T10:00:00.000Z', closedAt: null, notes: 'Entrega norte', verdict: null, distanceM: null, coverage: null,
  snapshotVersion: null, createdAt: '2026-03-01T10:00:00.000Z', createdBy: 1, closedBy: null, updatedAt: null, updatedBy: null, snapshot: null,
  remitos: [
    {
      id: 7, tripId: 1, number: 'R-0007', customer: 'ACME', destination: null, notes: null, stopId: 4, createdAt: '2026-03-01T10:00:00.000Z', createdBy: 1, updatedAt: null, updatedBy: null,
      lines: [], files: [{ id: 'f1', name: 'firma.pdf', mime: 'application/pdf', size: 10, uploadedAt: '2026-03-01T10:00:00.000Z' }],
    },
  ],
  stops: [{ id: 4, tripId: 1, position: 0, geofenceId: 2, name: 'Depósito', shape: 'circle', addedAt: '2026-03-01T10:00:00.000Z', addedBy: 1 }],
}
const stopItem = {
  stopId: 4, position: 0, geofenceId: 2, name: 'Depósito', status: 'insufficient_data', firstArrival: null, lastDeparture: null, visitCount: 0, totalDwellMinutes: 0,
  arrivalClipped: false, departureClipped: false, outOfSequence: false, visits: [], temp: null, linkedRemitoIds: [7],
}
const closed = (stops: unknown, version = 2): Trip => ({
  ...base, closedAt: '2026-03-01T14:00:00.000Z', verdict: 'compliant', snapshotVersion: version, snapshot: { stops },
})
const section = (items: unknown[]) => ({ minDwellMinutes: 5, mergeGapMinutes: 10, outOfSequence: [], items })
const render = (trip: Trip, readonly = false, closing = false) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <TripDetail trip={trip} readonly={readonly} initialClosing={closing} />
      </MemoryRouter>
    </QueryClientProvider>,
  )

describe('canEditTrip', () => {
  it('needs an open trip and a session that can write', () => {
    expect(canEditTrip(base, false)).toBe(true)
    expect(canEditTrip(base, true)).toBe(false)
    expect(canEditTrip(closed(section([])), false)).toBe(false)
  })
})

describe('TripDetail, open trip', () => {
  it('shows header, planner, remitos and the close action for a writer', () => {
    const html = render(base)
    expect(html).toContain('En curso')
    expect(html).toContain('Entrega norte')
    expect(html).toContain('Quitar Depósito')
    expect(html).toContain('Agregar remito')
    expect(html).toContain('Cerrar viaje')
  })

  it('renders no mutation controls for a read-only session', () => {
    const html = render(base, true)
    expect(html).not.toContain('<button')
    expect(html).not.toContain('<input')
    expect(html).not.toContain('<textarea')
    expect(html).not.toContain('<select')
    expect(html).toContain('Depósito')
    expect(html).toContain('R-0007')
    expect(html).toContain('/docs-api/remitos/7/files/f1')
  })
})

describe('TripDetail, open trip progress', () => {
  const entry = (over: object = {}) => ({ stopId: 4, status: 'pending', supported: true, arrivalAt: null, arrivalClipped: false, departureAt: null, extraVisits: [], ...over })
  const withProgress = (stops: unknown[], available = true): Trip => ({ ...base, stopProgress: { available, updatedAt: '2026-03-01T10:30:00.000Z', stops } }) as Trip

  it('shows the live state of each planned stop for a writer (S27, R-U3)', () => {
    expect(render(withProgress([entry({ status: 'inside', arrivalAt: '2026-03-01T10:05:00.000Z' })]))).toContain('En la parada (desde ')
    expect(render(withProgress([entry()]))).toContain('Pendiente')
  })

  it('shows it read-only too, with no controls', () => {
    const html = render(withProgress([entry()]), true)
    expect(html).toContain('Pendiente')
    expect(html).not.toContain('<button')
  })

  it('says "Progreso no disponible" for unavailable or missing progress, without failing (S26, R-U2)', () => {
    expect(render(withProgress([], false))).toContain('Progreso no disponible')
    expect(render({ ...base, stopProgress: null })).toContain('Progreso no disponible')
    expect(render({ ...base, stopProgress: null })).toContain('Depósito')
    expect(render(base)).toContain('Progreso no disponible')
  })

  it('treats a planned stop the progress does not know yet as pending (plan edit, S30)', () => {
    const edited: Trip = { ...withProgress([entry()]), stops: [...base.stops, { ...base.stops[0]!, id: 9, position: 1, name: 'Cliente Sur' }] }
    const html = render(edited)
    expect(html).toContain('Cliente Sur')
    expect(html.split('Pendiente').length - 1).toBe(2)
  })

  it('does not show progress for a closed trip, which keeps its snapshot stops (R-U4)', () => {
    const html = render({ ...closed(section([stopItem])), stopProgress: { available: true, updatedAt: null, stops: [entry()] } } as Trip)
    expect(html).not.toContain('Pendiente')
    expect(html).not.toContain('Progreso no disponible')
    expect(html).toContain('Datos insuficientes')
  })
})

describe('TripDetail, closed trip', () => {
  it('is read-only and shows the verdict and the stop results', () => {
    const html = render(closed(section([stopItem])))
    expect(html).toContain('Cumple')
    expect(html).toContain('Datos insuficientes')
    expect(html).not.toContain('No visitada')
    expect(html).not.toContain('<button')
    expect(html).not.toContain('<input')
  })

  it('says there are no recorded stops for a legacy snapshot and never rebuilds them from the plan', () => {
    const legacy = closed(undefined, 1)
    const html = render({ ...legacy, remitos: legacy.remitos.map((r) => ({ ...r, stopId: null })) })
    expect(html).toContain(LEGACY_STOPS_TEXT)
    expect(html).not.toContain('Depósito')
  })

  it('warns when some stops could not be shown', () => {
    const html = render(closed(section([stopItem, null])))
    expect(html).toContain(PARTIAL_STOPS_TEXT)
    expect(html).toContain('Datos insuficientes')
  })
})

describe('CloseFailure', () => {
  const show = (error: unknown) => renderToStaticMarkup(<CloseFailure error={error} busy={false} onRetry={() => {}} />)

  it('offers "Reintentar" only for retryable errors', () => {
    expect(show(new TripsError(409, 'close_in_progress', 'Hay un cierre en curso.'))).toContain('Reintentar')
    expect(show(new TripsError(409, 'stops_changed', 'Las paradas cambiaron.'))).toContain('Reintentar')
    expect(show(new TripsError(503, 'close_busy', 'Ocupado.'))).toContain('Reintentar')
  })

  it('shows the message without a retry for definitive errors', () => {
    const html = show(new TripsError(409, 'trip_closed', 'El viaje ya está cerrado.'))
    expect(html).toContain('El viaje ya está cerrado.')
    expect(html).not.toContain('Reintentar')
  })

  it('renders nothing without an error', () => {
    expect(show(null)).toBe('')
  })
})

describe('close dialog gate', () => {
  it('opens only when the user can edit and asked to close', () => {
    expect(closeDialogOpen(true, true)).toBe(true)
    expect(closeDialogOpen(true, false)).toBe(false)
    expect(closeDialogOpen(false, true)).toBe(false)
  })

  it('does not even reach the dialog without edit rights, even if the closing state were set', () => {
    // The dialog is a portal: reaching it would throw in the static renderer (no document)
    expect(() => render(base, true, true)).not.toThrow()
    expect(() => render(closed(section([stopItem])), false, true)).not.toThrow()
    expect(render(base, true, true)).not.toContain('Cerrar viaje')
  })
})

describe('TripDetail, report link', () => {
  it('links to the report only once the trip is closed', () => {
    expect(render(closed(section([])))).toContain('href="/trips/1/report"')
    expect(render(base)).not.toContain('/report')
    expect(render(closed(section([])), true)).toContain('href="/trips/1/report"')
  })
})
