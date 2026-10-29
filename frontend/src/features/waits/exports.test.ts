import { describe, expect, it } from 'vitest'
import { pdfHeaderLines, waitReportSheets } from './exports'
import { REPORT_HEAD, TRUNCATED_NOTICE } from './reportView'
import type { WaitReportRow } from './service'

const row = (id: number): WaitReportRow => ({
  id,
  status: 'closed',
  deviceId: 1,
  deviceName: `U${id}`,
  geofenceId: 10,
  geofenceName: 'Dock',
  startedAt: '2026-10-27T13:00:00.000Z',
  sensorAt: null,
  endedAt: '2026-10-27T13:50:00.000Z',
  waitMinutes: 50,
  operationMinutes: null,
  thresholdMin: 30,
  exceeded: true,
  sinOperacion: false,
  lowConfidence: false,
  endReason: 'exit',
})

describe('waitReportSheets', () => {
  it('has one sheet with the ten columns and one row per report row', () => {
    const sheets = waitReportSheets([row(1), row(2), row(3)], false)
    expect(sheets).toHaveLength(1)
    expect(sheets[0]!.columns.map((c) => c.header)).toEqual(REPORT_HEAD)
    expect(sheets[0]!.rows).toHaveLength(3)
    expect(sheets[0]!.rows.every((r) => r.length === 10)).toBe(true)
    expect(sheets[0]!.rows.map((r) => r[0])).toEqual(['U1', 'U2', 'U3'])
  })

  it('a truncated result adds a sheet that says so, with the same rows in the data sheet', () => {
    const sheets = waitReportSheets([row(1), row(2)], true)
    expect(sheets).toHaveLength(2)
    expect(sheets[0]!.rows).toHaveLength(2)
    expect(sheets[1]!.name).toBe('Resultado truncado')
    expect(sheets[1]!.rows).toEqual([[TRUNCATED_NOTICE]])
  })
})

describe('pdfHeaderLines', () => {
  it('names the period and filters, and carries the truncated notice only when truncated', () => {
    const base = { from: '2026-10-01', to: '2026-10-27', unit: 'Todas las unidades', geofence: 'Dock', exceeded: true, sinOperacion: false, generated: '28/10/2026 12:00' }
    const lines = pdfHeaderLines({ ...base, truncated: false })
    expect(lines).toEqual(['Período: 01/10/2026 al 27/10/2026 (por la fecha de entrada)', 'Unidades: Todas las unidades · Geocerca: Dock · Solo superadas', 'Generado: 28/10/2026 12:00'])
    const cut = pdfHeaderLines({ ...base, exceeded: false, sinOperacion: true, truncated: true })
    expect(cut[1]).toBe('Unidades: Todas las unidades · Geocerca: Dock · Solo sin operación')
    expect(cut).toContain(TRUNCATED_NOTICE)
  })
})
