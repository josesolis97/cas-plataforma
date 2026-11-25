import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { emptyLine, emptyRemitoForm, validateRemito } from './form'
import { RemitoCard } from './RemitoCard'
import { RemitoFields } from './RemitoForm'
import type { Remito, TripStop } from './service'

const stops = [
  { id: 4, position: 0, name: 'Depósito' },
  { id: 9, position: 1, name: 'Cliente Norte' },
] as TripStop[]

const remito: Remito = {
  id: 7, tripId: 1, number: 'R-1', customer: 'ACME', destination: 'Rosario', notes: null, stopId: 9, createdAt: '2026-03-01T00:00:00.000Z', createdBy: 1,
  updatedAt: null, updatedBy: null,
  lines: [{ id: 1, position: 0, product: 'Leche', quantity: 12, unit: 'kg', lot: 'L1', tempMin: 2, tempMax: 8, coldChain: true }],
  files: [{ id: 'f1', name: 'firma.pdf', mime: 'application/pdf', size: 10, uploadedAt: '2026-03-01T00:00:00.000Z' }],
}
const noop = () => {}
const card = (canEdit: boolean) =>
  renderToStaticMarkup(<RemitoCard remito={remito} stops={stops} canEdit={canEdit} busy={false} onEdit={noop} onDelete={noop} onUpload={noop} onDeleteFile={noop} />)

describe('RemitoFields', () => {
  it('shows the validation message under each invalid field, including lines', () => {
    const value = { ...emptyRemitoForm(), lines: [emptyLine()] }
    const html = renderToStaticMarkup(<RemitoFields value={value} errors={validateRemito(value)} stops={stops} busy={false} onChange={noop} />)
    expect(html).toContain('Indicá el número de remito.')
    expect(html).toContain('Indicá el cliente.')
    expect(html).toContain('Indicá el producto.')
    expect(html).toContain('La cantidad debe ser mayor que 0')
    expect(html).toContain('aria-invalid="true"')
  })

  it('offers "Sin parada" and the planned stops in the selector', () => {
    const html = renderToStaticMarkup(<RemitoFields value={emptyRemitoForm()} errors={{}} stops={stops} busy={false} onChange={noop} />)
    expect(html).toContain('>Sin parada<')
    expect(html).toContain('>1. Depósito<')
    expect(html).toContain('>2. Cliente Norte<')
    expect(html).not.toContain('role="alert"')
  })
})

describe('RemitoCard', () => {
  it('shows data, the stop, the lines and the file links', () => {
    const html = card(true)
    expect(html).toContain('R-1 · ACME')
    expect(html).toContain('Parada: Cliente Norte')
    expect(html).toContain('Leche · 12 kg · lote L1 · 2 a 8 °C')
    expect(html).toContain('/docs-api/remitos/7/files/f1')
    expect(html).toContain('/docs-api/remitos/7/files/f1?download=1')
    expect(html).toContain('1 de 10')
  })

  it('renders no controls at all when the user cannot edit', () => {
    const html = card(false)
    expect(html).not.toContain('<button')
    expect(html).not.toContain('<input')
    expect(html).toContain('/docs-api/remitos/7/files/f1')
  })

  it('marks a remito without a stop as trip-level', () => {
    const html = renderToStaticMarkup(
      <RemitoCard remito={{ ...remito, stopId: null }} stops={stops} canEdit={false} busy={false} onEdit={noop} onDelete={noop} onUpload={noop} onDeleteFile={noop} />,
    )
    expect(html).toContain('Rosario · Sin parada')
  })
})
