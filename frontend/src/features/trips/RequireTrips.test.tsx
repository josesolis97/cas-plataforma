import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { TripsGate } from './RequireTrips'

const secret = <p>DATOS DE VIAJES</p>

describe('TripsGate', () => {
  it('renders the "no access" state and none of the children when casTrips is off', () => {
    const html = renderToStaticMarkup(<TripsGate user={{ casTrips: false }}>{secret}</TripsGate>)
    expect(html).toContain('Sin acceso')
    expect(html).not.toContain('DATOS DE VIAJES')
  })

  it('renders the "no access" state when there is no user', () => {
    const html = renderToStaticMarkup(<TripsGate user={undefined}>{secret}</TripsGate>)
    expect(html).toContain('Sin acceso')
    expect(html).not.toContain('DATOS DE VIAJES')
  })

  it('renders the children when casTrips is on', () => {
    const html = renderToStaticMarkup(<TripsGate user={{ casTrips: true }}>{secret}</TripsGate>)
    expect(html).toContain('DATOS DE VIAJES')
    expect(html).not.toContain('Sin acceso')
  })
})
