import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Geofence, StopProgressEntry } from './service'
import { geofenceOptions, UNSUPPORTED_WARNING, type PlannedStop } from './planner'
import { StopPlanner } from './StopPlanner'

const geofences: Geofence[] = [
  { id: 1, name: 'Depósito', shape: 'circle', supported: true },
  { id: 2, name: 'Cliente Norte', shape: 'polygon', supported: true },
  { id: 3, name: 'Ruta rara', shape: null, supported: false, reason: 'unsupported_shape' },
]
const stops: PlannedStop[] = [
  { key: 1, name: 'Depósito', supported: true },
  { key: 3, name: 'Ruta rara', supported: false },
]
const noop = () => {}
const render = (props: Partial<Parameters<typeof StopPlanner>[0]> = {}) =>
  renderToStaticMarkup(<StopPlanner stops={stops} geofences={geofences} canEdit busy={false} onAdd={noop} onMove={noop} onRemove={noop} {...props} />)

describe('geofenceOptions', () => {
  it('leaves out the geofences already planned and marks the unsupported ones', () => {
    const [group] = geofenceOptions(geofences, [1])
    expect(group!.options.map((o) => o.value)).toEqual(['2', '3'])
    expect(group!.options[1]!.label).toContain('geometría no soportada')
  })
})

describe('StopPlanner', () => {
  it('lists the stops in planned order', () => {
    const html = render()
    expect(html.indexOf('Depósito')).toBeGreaterThan(-1)
    expect(html.indexOf('Depósito')).toBeLessThan(html.indexOf('Ruta rara'))
  })

  it('warns about an unsupported geofence but still lets it be planned', () => {
    const html = render()
    expect(html).toContain(UNSUPPORTED_WARNING)
    expect(UNSUPPORTED_WARNING).toBe('Geometría no soportada: no se podrá verificar la visita')
    expect(html.split(UNSUPPORTED_WARNING).length - 1).toBe(1)
    expect(render({ stops: [stops[0]!] })).not.toContain(UNSUPPORTED_WARNING)
    expect(html).toContain('Quitar Ruta rara')
  })

  it('disables moving the first stop up and the last one down', () => {
    const html = render()
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Subir Depósito"|aria-label="Subir Depósito"[^>]*disabled=""/)
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Bajar Ruta rara"|aria-label="Bajar Ruta rara"[^>]*disabled=""/)
    expect(html).not.toMatch(/aria-label="Bajar Depósito"[^>]*disabled=""|disabled=""[^>]*aria-label="Bajar Depósito"/)
  })

  it('is read-only without canEdit: no controls to move, remove or add', () => {
    const html = render({ canEdit: false })
    expect(html).toContain('Depósito')
    expect(html).not.toContain('Quitar')
    expect(html).not.toContain('Subir')
    expect(html).not.toContain('Agregar parada')
  })

  it('says so when there are no stops, and shows a geofence loading failure', () => {
    expect(render({ stops: [] })).toContain('Sin paradas planificadas')
    expect(render({ geofences: undefined, geofencesError: 'No se pudo cargar.' })).toContain('No se pudo cargar.')
  })
})

describe('StopPlanner, progress', () => {
  const prog = (stopId: number, over: Partial<StopProgressEntry> = {}): StopProgressEntry => ({
    stopId, status: 'pending', supported: true, arrivalAt: null, arrivalClipped: false, departureAt: null, extraVisits: [], ...over,
  })

  it('shows the state of each stop in plan order, with later visits under the stop (S27, S28)', () => {
    const progress = new Map([
      [1, prog(1, { status: 'completed', arrivalAt: '2026-03-01T10:05:00.000Z', departureAt: '2026-03-01T11:40:00.000Z', extraVisits: [{ arrivalAt: '2026-03-01T13:00:00.000Z', departureAt: null }] })],
      [3, prog(3)],
    ])
    const html = render({ progress })
    expect(html).toContain('Terminada (')
    expect(html).toContain('Pendiente')
    expect(html).toContain('Otras visitas')
    expect(html.indexOf('Terminada (')).toBeLessThan(html.indexOf('Pendiente'))
  })

  it('also works read-only (no controls) and with progress still editable', () => {
    const progress = new Map([[1, prog(1)]])
    expect(render({ progress, canEdit: false })).toContain('Pendiente')
    expect(render({ progress, canEdit: false })).not.toContain('Quitar')
    expect(render({ progress })).toContain('Quitar Depósito')
  })

  it('says "Progreso no disponible" once, keeping the planned stops (R-U2)', () => {
    const html = render({ progressUnavailable: true })
    expect(html.split('Progreso no disponible').length - 1).toBe(1)
    expect(html).toContain('Depósito')
    expect(html).not.toContain('Pendiente')
  })

  it('shows nothing about progress when it is not provided (closed trips, other uses)', () => {
    const html = render()
    expect(html).not.toContain('Pendiente')
    expect(html).not.toContain('Progreso no disponible')
  })
})
