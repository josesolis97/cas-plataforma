import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Position, Unit } from '@/api'
import { SharedUnitDetails } from './SharedUnitDetails'

const unit = {
  id: 1,
  name: 'Camión 7',
  category: null,
  lastUpdate: null,
  fuelCapacityLiters: 200,
  attributes: {},
} as unknown as Unit

const position = {
  unitId: 1,
  time: '2026-01-01T12:00:00Z',
  lat: -34.6,
  lng: -58.4,
  speedKmh: 62,
  course: 90,
  ignition: true,
  totalDistanceKm: 12345.6,
  odometerSource: 'device',
  address: 'Av. Siempre Viva 742',
  fuelPercent: 50,
  fuelLiters: 100,
  temp1: 4,
  sensors: [],
  media: [],
  attributes: { battery: 99 },
} as unknown as Position

const render = (props: Partial<Parameters<typeof SharedUnitDetails>[0]> = {}) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <SharedUnitDetails unit={unit} position={position} state="moving" {...props} />
    </QueryClientProvider>,
  )

describe('SharedUnitDetails', () => {
  it('shows speed, course, engine, mileage and address', () => {
    const html = render()
    expect(html).toContain('Camión 7')
    expect(html).toContain('90°')
    expect(html).toContain('Encendido')
    expect(html).toContain('Kilometraje')
    expect(html).toContain('Av. Siempre Viva 742')
  })

  it('does not expose fuel, temperature, raw telemetry or session actions', () => {
    const html = render()
    expect(html).not.toContain('Compartir')
    expect(html).not.toContain('Historial')
    expect(html).not.toContain('Seguir')
    expect(html).not.toContain('Personalizar')
    expect(html).not.toContain('Telemetría cruda')
    expect(html).not.toContain('battery')
  })

  it('offers a way back to the list only when asked', () => {
    expect(render()).not.toContain('Volver a la lista')
    expect(render({ onClose: () => {} })).toContain('Volver a la lista')
  })

  it('explains a unit without position', () => {
    const html = render({ position: undefined })
    expect(html).toContain('todavía no reportó posición')
    expect(html).not.toContain('Kilometraje')
  })
})
