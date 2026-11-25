import { describe, expect, it } from 'vitest'
import { OUT_OF_SEQUENCE_LABEL, stopStatusMeta, STOP_STATUS_META, tripVerdictMeta, TRIP_VERDICT_META, type StopStatus } from './status'
import type { TripVerdict } from './service'

const VERDICTS: TripVerdict[] = ['compliant', 'deviation', 'no_data', 'insufficient_coverage', 'not_applicable']
const STOPS: StopStatus[] = ['visited', 'not_visited', 'insufficient_data', 'unsupported_geometry']

describe('TRIP_VERDICT_META', () => {
  it('has a Spanish label and a tone for each verdict', () => {
    expect(VERDICTS.map((v) => TRIP_VERDICT_META[v].label)).toEqual(['Cumple', 'Desvío de temperatura', 'Sin datos de temperatura', 'Cobertura insuficiente', 'Sin control de temperatura'])
    expect(TRIP_VERDICT_META.compliant.tone).toBe('ok')
    expect(TRIP_VERDICT_META.deviation.tone).toBe('critical')
    expect(TRIP_VERDICT_META.no_data.tone).toBe('neutral')
    expect(TRIP_VERDICT_META.insufficient_coverage.tone).toBe('warn')
    expect(TRIP_VERDICT_META.not_applicable.tone).toBe('neutral')
  })

  it('labels a trip without verdict (still open) apart from every verdict', () => {
    const m = tripVerdictMeta(null)
    expect(m.label).toBe('En curso')
    expect(VERDICTS.map((v) => tripVerdictMeta(v).label)).not.toContain('En curso')
  })

  it('does not call a not-evaluated trip "Cumple"', () => {
    for (const v of ['no_data', 'insufficient_coverage', 'not_applicable'] as const) expect(TRIP_VERDICT_META[v].tone).not.toBe('ok')
  })
})

describe('STOP_STATUS_META', () => {
  it('has the four Spanish labels', () => {
    expect(STOPS.map((s) => STOP_STATUS_META[s].label)).toEqual(['Visitada', 'No visitada', 'Datos insuficientes', 'Geometría no soportada'])
  })

  it('never presents insufficient data or an unsupported geometry as "No visitada"', () => {
    for (const s of ['insufficient_data', 'unsupported_geometry'] as const) {
      expect(STOP_STATUS_META[s].label).not.toMatch(/no visitada/i)
      expect(STOP_STATUS_META[s].tone).toBe('neutral')
    }
    expect(STOP_STATUS_META.not_visited.tone).toBe('warn')
    expect(STOP_STATUS_META.visited.tone).toBe('ok')
  })

  it('falls back to a neutral "Estado desconocido" for a status a newer server may send, never to "No visitada"', () => {
    const m = stopStatusMeta('from_the_future')
    expect(m.label).toBe('Estado desconocido')
    expect(m.tone).toBe('neutral')
    expect(stopStatusMeta('visited').label).toBe('Visitada')
  })

  it('has the out-of-sequence label', () => {
    expect(OUT_OF_SEQUENCE_LABEL).toBe('Fuera de secuencia')
  })
})
