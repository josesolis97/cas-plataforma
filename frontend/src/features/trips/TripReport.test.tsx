import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { buildReport } from './report'
import { closedInconsistent, closedV1, closedV2, NOW } from './reportFixtures'
import { TripReport } from './TripReport'
import type { Trip } from './service'

const render = (trip: Trip) => {
  const r = buildReport(trip, { unitName: 'Camión 12', now: NOW })
  if (r.kind !== 'ready') throw new Error('expected ready')
  return renderToStaticMarkup(<TripReport report={r.report} />)
}

describe('TripReport smoke', () => {
  it('renders the full report of a closed v2 trip', () => {
    const html = render(closedV2)
    // header
    expect(html).toContain('Reporte de viaje')
    expect(html).toContain('Registro interno de trazabilidad (no es un documento fiscal)')
    expect(html).toContain('Camión 12')
    expect(html).toContain('Ruta sur')
    // summary
    expect(html).toContain('182,4 km')
    expect(html).toContain('5 h 30 min')
    // cold chain
    expect(html).toContain('Desvío de temperatura')
    expect(html).toContain('94 %')
    expect(html).toContain('4 lecturas descartadas')
    // stops
    expect(html).toContain('Depósito Central')
    expect(html).toContain('Visitada')
    expect(html).toContain('2 visitas')
    expect(html).toContain('Sucursal Norte')
    expect(html).toContain('Datos insuficientes')
    expect(html).not.toContain('No visitada')
    expect(html).toContain('Permanencia mínima considerada: 5 min')
    // remitos
    expect(html).toContain('Remito R-0007')
    expect(html).toContain('Frigorífico Sur')
    expect(html).toContain('Helado 1 L')
    expect(html).toContain('Lote L-2201')
    expect(html).toContain('-25 °C a -18 °C')
    expect(html).toContain('35,5 min fuera de rango')
    expect(html).toContain('remito-firmado.pdf, foto-entrega.jpg')
    expect(html).toContain('Remito R-0008')
    expect(html).toContain('Sin archivos')
    // footer
    expect(html).toContain('Versión de registro 2')
    expect(html).toContain('Generado el')
  })

  it('keeps stop and remito blocks together when printing', () => {
    const html = render(closedV2)
    expect(html.match(/break-inside-avoid/g)!.length).toBeGreaterThanOrEqual(4)
  })

  it('shows legacy trips without stops', () => {
    const html = render(closedV1)
    expect(html).toContain('Sin paradas registradas')
    expect(html).toContain('Versión de registro 1')
    expect(html).toContain('Sin parada')
    expect(html).not.toContain('Permanencia mínima')
  })

  it('shows an unavailable distance with its reason', () => {
    const html = render(closedInconsistent)
    expect(html).toContain('No disponible')
    expect(html).toContain('datos de odómetro inconsistentes')
    expect(html).not.toContain('182,4 km')
  })

  it('notes a partial stops section', () => {
    const t = { ...closedV2, snapshot: { ...(closedV2.snapshot as object), stops: { minDwellMinutes: 5, mergeGapMinutes: 10, outOfSequence: [], items: [null] } } }
    expect(render(t)).toContain('Algunas paradas no se pudieron mostrar')
  })

  it('flags a constant reading', () => {
    const base = closedV2.snapshot as { summary: { temp: object } }
    const t = { ...closedV2, snapshot: { ...base, summary: { ...base.summary, temp: { ...base.summary.temp, constantReading: true } } } }
    expect(render(t)).toContain('Lectura constante: verificar sensor')
  })
})
