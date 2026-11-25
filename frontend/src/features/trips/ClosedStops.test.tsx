import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ClosedStops } from './ClosedStops'
import { LEGACY_STOPS_TEXT, PARTIAL_STOPS_TEXT, type StopSnapshot, type StopsView } from './snapshot'
import type { Remito } from './service'

const item = (over: Partial<StopSnapshot> = {}): StopSnapshot => ({
  stopId: 1, position: 0, geofenceId: 5, name: 'Depósito', status: 'visited',
  firstArrival: '2026-03-01T10:00:00.000Z', lastDeparture: '2026-03-01T10:40:00.000Z', visitCount: 2, totalDwellMinutes: 40,
  arrivalClipped: false, departureClipped: false, outOfSequence: false, visits: [],
  temp: { segments: 3, min: 2, max: 6, avg: 4, gapMinutes: 0 }, linkedRemitoIds: [7], ...over,
})
const view = (items: StopSnapshot[], partial = false): StopsView => ({
  legacy: false, section: { minDwellMinutes: 5, mergeGapMinutes: 10, outOfSequence: [], items }, ...(partial ? { partial: true as const } : {}),
})
const remitos = [{ id: 7, number: 'R-0007' }] as Remito[]
const render = (v: StopsView) => renderToStaticMarkup(<ClosedStops view={v} remitos={remitos} />)

describe('ClosedStops', () => {
  it('shows legacy trips as having no recorded stops', () => {
    expect(render({ legacy: true })).toContain(LEGACY_STOPS_TEXT)
  })

  it('shows status, visit count, dwell, temperature and linked remitos per stop', () => {
    const html = render(view([item()]))
    expect(html).toContain('Depósito')
    expect(html).toContain('Visitada')
    expect(html).toContain('2 visitas')
    expect(html).toContain('40 min')
    expect(html).toContain('4 °C promedio ponderado por tiempo')
    expect(html).toContain('R-0007')
    expect(html).not.toContain(PARTIAL_STOPS_TEXT)
  })

  it('never labels missing data as not visited', () => {
    const html = render(view([item({ status: 'insufficient_data', visitCount: 0, firstArrival: null, lastDeparture: null, temp: null })]))
    expect(html).toContain('Datos insuficientes')
    expect(html).not.toContain('No visitada')
    expect(html).toContain('Sin datos')
    expect(html).not.toContain('Llegada')
  })

  it('flags out-of-sequence stops and clipped times', () => {
    const html = render(view([item({ outOfSequence: true, arrivalClipped: true, departureClipped: true, visitCount: 1 })]))
    expect(html).toContain('Fuera de secuencia')
    expect(html).toContain('desde antes del inicio del viaje')
    expect(html).toContain('hasta después del fin del viaje')
    expect(html).toContain('1 visita')
  })

  it('warns when some stops could not be shown but still lists the rest', () => {
    const html = render(view([item()], true))
    expect(html).toContain(PARTIAL_STOPS_TEXT)
    expect(html).toContain('Depósito')
  })

  it('says so when the section is empty (not legacy)', () => {
    const html = render(view([]))
    expect(html).not.toContain(LEGACY_STOPS_TEXT)
    expect(html).toContain('Este viaje no tenía paradas planificadas')
  })
})
