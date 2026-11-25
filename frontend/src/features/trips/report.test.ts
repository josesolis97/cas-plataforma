import { describe, expect, it } from 'vitest'
import { dayjs } from '@/lib/format'
import { closedInconsistent, closedV1, closedV2, NOW, openTrip, remito, stopItem } from './reportFixtures'
import { buildReport, KM_INCONSISTENT_TEXT, REPORT_DISCLAIMER, REPORT_UNAVAILABLE_TEXT } from './report'
import { LEGACY_STOPS_TEXT } from './snapshot'

const built = (trip = closedV2, unit = 'Camión 12') => {
  const r = buildReport(trip, { unitName: unit, now: NOW })
  if (r.kind !== 'ready') throw new Error('expected a ready report')
  return r.report
}

describe('buildReport', () => {
  it('is unavailable while the trip is open', () => {
    const r = buildReport(openTrip, { unitName: 'X', now: NOW })
    expect(r).toEqual({ kind: 'unavailable', text: REPORT_UNAVAILABLE_TEXT })
    expect(REPORT_UNAVAILABLE_TEXT).toBe('El reporte está disponible al cerrar el viaje')
  })

  it('states it is an internal record, not a fiscal document', () => {
    const r = built()
    expect(r.title).toBe('Reporte de viaje')
    expect(r.disclaimer).toBe(REPORT_DISCLAIMER)
    expect(REPORT_DISCLAIMER).toContain('Registro interno de trazabilidad')
    expect(REPORT_DISCLAIMER).toContain('no es un documento fiscal')
  })

  it('builds the header from the stored trip', () => {
    const h = built().header
    expect(h.unit).toBe('Camión 12')
    expect(h.tripId).toBe(1)
    expect(h.openedAt).toBe(dayjs(closedV2.startedAt).format('DD/MM/YYYY HH:mm'))
    expect(h.closedAt).toBe(dayjs(closedV2.closedAt!).format('DD/MM/YYYY HH:mm'))
    expect(h.openedBy).toBe('Usuario 3')
    expect(h.closedBy).toBe('Usuario 4')
    expect(h.notes).toBe('Ruta sur')
  })

  it('summarises distance, positions and duration', () => {
    const s = built().summary
    expect(s.km).toBe('182,4 km')
    expect(s.kmNote).toBeNull()
    expect(s.duration).toBe('5 h 30 min')
    expect(s.start).toBe('-34.600000, -58.400000')
    expect(s.end).toBe('-34.900000, -57.900000')
  })

  it('explains an unavailable distance', () => {
    const s = built(closedInconsistent).summary
    expect(s.km).toBe('No disponible')
    expect(s.kmNote).toBe(KM_INCONSISTENT_TEXT)
    expect(KM_INCONSISTENT_TEXT).toContain('datos de odómetro inconsistentes')
  })

  it('does not invent a reason when km is simply unknown', () => {
    const t = { ...closedV2, snapshot: { ...(closedV2.snapshot as object), summary: { ...(closedV2.snapshot as { summary: object }).summary, km: null } } }
    const s = built(t).summary
    expect(s.km).toBe('No disponible')
    expect(s.kmNote).toBeNull()
  })

  it('shows missing positions as unknown', () => {
    const t = { ...closedV2, snapshot: { ...(closedV2.snapshot as object), summary: { ...(closedV2.snapshot as { summary: object }).summary, start: null, end: null } } }
    expect(built(t).summary.start).toBe('—')
    expect(built(t).summary.end).toBe('—')
  })

  it('reports the cold chain verdict, coverage and temperatures from the snapshot', () => {
    const c = built().coldChain!
    expect(c.verdict.label).toBe('Desvío de temperatura')
    expect(c.coverage).toBe('94 %')
    expect(c.min).toBe('-22 °C')
    expect(c.max).toBe('-15 °C')
    expect(c.avg).toBe('-19,8 °C')
    expect(c.gaps).toBe('20 min sin lectura')
    expect(c.constantNote).toBeNull()
  })

  it('flags a constant reading', () => {
    const base = closedV2.snapshot as { summary: { temp: object } }
    const t = { ...closedV2, snapshot: { ...base, summary: { ...base.summary, temp: { ...base.summary.temp, constantReading: true } } } }
    expect(built(t).coldChain!.constantNote).toBe('Lectura constante: verificar sensor')
  })

  it('tallies rejected readings with a label per reason', () => {
    expect(built().coldChain!.rejected).toBe('4 lecturas descartadas: todo en cero 3, fuera de rango 1')
  })

  it('says so when no reading was rejected', () => {
    const base = closedV2.snapshot as { summary: { temp: object } }
    const t = { ...closedV2, snapshot: { ...base, summary: { ...base.summary, temp: { ...base.summary.temp, rejected: {} } } } }
    expect(built(t).coldChain!.rejected).toBe('Sin lecturas descartadas')
  })

  it('shows temperatures as unknown when there were no valid readings', () => {
    const base = closedV2.snapshot as { summary: { temp: object } }
    const temp = { ...base.summary.temp, samples: 0, min: null, max: null, avg: null, coverage: 0 }
    const c = built({ ...closedV2, verdict: 'no_data', snapshot: { ...base, summary: { ...base.summary, temp } } }).coldChain!
    expect(c.verdict.label).toBe('Sin datos de temperatura')
    expect(c.min).toBe('—')
    expect(c.avg).toBe('—')
  })

  it('has no cold chain section when the snapshot has no summary', () => {
    expect(built({ ...closedV2, snapshot: {} }).coldChain).toBeNull()
  })

  it('lists stored stops with their figures', () => {
    const s = built().stops
    if (s.legacy) throw new Error('expected v2')
    expect(s.items).toHaveLength(2)
    const [a, b] = s.items
    expect(a!.order).toBe(1)
    expect(a!.name).toBe('Depósito Central')
    expect(a!.status.label).toBe('Visitada')
    expect(a!.arrival).toBe(dayjs('2026-03-01T10:00:00.000Z').format('DD/MM/YYYY HH:mm'))
    expect(a!.dwell).toBe('40 min · 2 visitas')
    expect(a!.temp).toContain('5,5 °C promedio ponderado por tiempo')
    expect(a!.outOfSequence).toBe(false)
    expect(b!.status.label).toBe('Datos insuficientes')
    expect(b!.arrival).toBeNull()
    expect(b!.temp).toBe('Sin datos')
    expect(s.minDwell).toBe('Permanencia mínima considerada: 5 min')
  })

  it('uses clipped wording and the out-of-sequence flag', () => {
    const t = {
      ...closedV2,
      snapshot: {
        ...(closedV2.snapshot as object),
        stops: { minDwellMinutes: 5, mergeGapMinutes: 10, outOfSequence: [1], items: [stopItem({ arrivalClipped: true, departureClipped: true, outOfSequence: true })] },
      },
    }
    const s = built(t).stops
    if (s.legacy) throw new Error('expected v2')
    expect(s.items[0]!.arrival).toBe('desde antes del inicio del viaje')
    expect(s.items[0]!.departure).toBe('hasta después del fin del viaje')
    expect(s.items[0]!.outOfSequence).toBe(true)
  })

  it('never reads missing data as not visited', () => {
    const s = built().stops
    if (s.legacy) throw new Error('expected v2')
    expect(s.items[1]!.status.label).not.toBe('No visitada')
  })

  it('shows legacy v1 trips as having no recorded stops', () => {
    const s = built(closedV1).stops
    expect(s).toEqual({ legacy: true, text: LEGACY_STOPS_TEXT })
  })

  it('flags a partial stops section', () => {
    const t = { ...closedV2, snapshot: { ...(closedV2.snapshot as { stops: { items: unknown[] } }), stops: { ...(closedV2.snapshot as { stops: object }).stops, items: [null, stopItem({})] } } }
    const s = built(t).stops
    if (s.legacy) throw new Error('expected v2')
    expect(s.partial).toBe(true)
    expect(s.items).toHaveLength(1)
  })

  it('does not flag a complete section as partial', () => {
    const s = built().stops
    if (s.legacy) throw new Error('expected v2')
    expect(s.partial).toBe(false)
  })

  it('builds the remitos with their delivery stop window and line results', () => {
    const [r1, r2] = built().remitos
    expect(r1!.number).toBe('R-0007')
    expect(r1!.customer).toBe('Frigorífico Sur')
    expect(r1!.destination).toBe('Av. Siempre Viva 742')
    expect(r1!.stop).toEqual({
      name: 'Depósito Central',
      arrival: dayjs('2026-03-01T10:00:00.000Z').format('DD/MM/YYYY HH:mm'),
      departure: dayjs('2026-03-01T10:40:00.000Z').format('DD/MM/YYYY HH:mm'),
      status: 'Visitada',
    })
    expect(r1!.lines[0]).toMatchObject({ product: 'Helado 1 L', quantity: '120', unit: 'cajas', lot: 'L-2201', range: '-25 °C a -18 °C' })
    expect(r1!.lines[0]!.result!.label).toBe('Desvío de temperatura')
    expect(r1!.lines[0]!.outOfRange).toBe('35,5 min fuera de rango')
    expect(r1!.lines[1]).toMatchObject({ product: 'Pallets vacíos', range: 'Sin rango', result: null, outOfRange: null })
    expect(r1!.files).toEqual(['remito-firmado.pdf', 'foto-entrega.jpg'])
    expect(r2!.stop!.status).toBe('Datos insuficientes')
    expect(r2!.stop!.arrival).toBeNull()
    expect(r2!.destination).toBeNull()
    expect(r2!.files).toEqual([])
  })

  it('leaves the stop out for a trip-level remito and for legacy trips', () => {
    expect(built(closedV1).remitos[0]!.stop).toBeNull()
    const t = { ...closedV2, remitos: [remito({ stopId: null })] }
    expect(built(t).remitos[0]!.stop).toBeNull()
  })

  it('uses the stored stop name when the snapshot item is gone', () => {
    const t = { ...closedV1, remitos: [remito({ stopId: 1 })], stops: closedV2.stops }
    const r = built(t).remitos[0]!
    expect(r.stop).toEqual({ name: 'Depósito Central', arrival: null, departure: null, status: null })
  })

  it('stamps the footer with generation time and snapshot version', () => {
    const f = built().footer
    expect(f.generatedAt).toBe(dayjs(NOW).format('DD/MM/YYYY HH:mm'))
    expect(f.snapshotVersion).toBe('Versión de registro 2')
    expect(built(closedV1).footer.snapshotVersion).toBe('Versión de registro 1')
  })
})
