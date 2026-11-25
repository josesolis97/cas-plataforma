import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Geofence } from './service'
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
