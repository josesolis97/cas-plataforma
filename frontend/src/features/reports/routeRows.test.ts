import { afterAll, describe, expect, it, vi } from 'vitest'
import type { Position, Unit } from '@/api'
import { exportFileName } from './fileName'
import {
  EMPTY_TEMP,
  PDF_MAX_ROWS,
  ROUTE_HEAD,
  ROUTE_MAX_DAYS,
  buildRouteRows,
  capForPdf,
  hasTemperatureSensor,
  routeHead,
  pdfLimitNote,
  routeXlsxRows,
  routePdfRows,
  routeRangeError,
  routeSheets,
  routeSummaryLines,
  routeTemperature,
  summarizeTemperature,
  tempText,
  type RouteRow,
} from './routeRows'

// Dates and the Excel cells depend on the local zone: pin it to the fleet's
vi.stubEnv('TZ', 'America/Argentina/Buenos_Aires')
afterAll(() => vi.unstubAllEnvs())

const unit = (attributes: Record<string, unknown> = {}) => ({ id: 1, name: 'Camión 5', attributes }) as unknown as Unit

const position = (over: Partial<Position> = {}): Position =>
  ({
    id: 1,
    unitId: 1,
    time: '2026-03-02T09:00:00.000Z',
    lat: -34.6,
    lng: -58.4,
    speedKmh: 0,
    address: null,
    ignition: null,
    temp1: null,
    attributes: {},
    ...over,
  }) as Position

const row = (over: Partial<RouteRow> = {}): RouteRow => ({
  id: 1,
  time: '2026-03-02T09:00:00.000Z',
  speedKmh: 0,
  temp: null,
  ignition: null,
  lat: -34.6,
  lng: -58.4,
  address: null,
  location: '-34.600000, -58.400000',
  event: '',
  ...over,
})

describe('routeRangeError', () => {
  it('accepts a range up to the maximum', () => {
    expect(routeRangeError('1', '2026-03-01T00:00', '2026-03-08T00:00')).toBeNull()
  })

  it('rejects more than 7 days with a clear message', () => {
    expect(routeRangeError('1', '2026-03-01T00:00', '2026-03-08T00:01')).toBe(`El rango máximo es de ${ROUTE_MAX_DAYS} días.`)
  })

  it('rejects an inverted or invalid range', () => {
    expect(routeRangeError('1', '2026-03-02T00:00', '2026-03-01T00:00')).toMatch(/posterior/)
    expect(routeRangeError('1', '', '2026-03-01T00:00')).toBe('Fechas no válidas.')
  })

  it('asks for a unit first', () => {
    expect(routeRangeError('', '2026-03-01T00:00', '2026-03-02T00:00')).toBe('Elegí una unidad.')
  })
})

describe('routeTemperature', () => {
  it('falls back to temp1 when no source is configured', () => {
    expect(routeTemperature(unit(), position({ temp1: 4.5 }))).toBe(4.5)
  })

  it('uses the configured source with scale', () => {
    const u = unit({ 'gauge.temp.source': 'io10', 'gauge.temp.scale': 0.1 })
    expect(routeTemperature(u, position({ temp1: 99, attributes: { io10: 85 } }))).toBeCloseTo(8.5)
  })

  it('still reads the temperature when the gauge is hidden from the panel', () => {
    expect(routeTemperature(unit({ 'gauge.temp.hidden': true }), position({ temp1: 3 }))).toBe(3)
  })

  it('drops values outside the sensor range or not numeric', () => {
    const u = unit({ 'gauge.temp.source': 'io10' })
    expect(routeTemperature(u, position({ attributes: { io10: 2000 } }))).toBeNull()
    expect(routeTemperature(u, position({ attributes: { io10: 'abc' } }))).toBeNull()
    expect(routeTemperature(u, position({ attributes: {} }))).toBeNull()
    expect(routeTemperature(unit(), position({ temp1: null }))).toBeNull()
  })
})

describe('buildRouteRows', () => {
  it('maps speed, ignition, address, coordinates fallback and alarms', () => {
    const rows = buildRouteRows(unit(), [
      position({ id: 1, speedKmh: 55.4, ignition: true, address: 'Av. Siempre Viva 742', temp1: 5 }),
      position({ id: 2, time: '2026-03-02T09:05:00.000Z', ignition: false, attributes: { alarm: 'sos,tampering' } }),
    ])
    expect(rows[0]).toMatchObject({ speedKmh: 55.4, ignition: true, location: 'Av. Siempre Viva 742', temp: 5, event: '' })
    expect(rows[1]).toMatchObject({ ignition: false, location: '-34.600000, -58.400000', event: 'Alarma: SOS, Manipulación' })
  })

  it('orders by time', () => {
    const rows = buildRouteRows(unit(), [
      position({ id: 2, time: '2026-03-02T10:00:00.000Z' }),
      position({ id: 1, time: '2026-03-02T09:00:00.000Z' }),
    ])
    expect(rows.map((r) => r.id)).toEqual([1, 2])
  })
})

describe('summarizeTemperature', () => {
  it('uses valid readings only', () => {
    const s = summarizeTemperature([row({ temp: 2 }), row({ temp: null }), row({ temp: 6 }), row({ temp: 4 })])
    expect(s).toEqual({ min: 2, max: 6, avg: 4, readings: 3, positions: 4 })
  })

  it('is null when no row has a reading', () => {
    expect(summarizeTemperature([row(), row()])).toBeNull()
    expect(summarizeTemperature([])).toBeNull()
  })
})

describe('texts', () => {
  it('formats temperature with one decimal or "Sin lectura"', () => {
    expect(tempText(4)).toBe('4,0')
    expect(tempText(-18.26)).toBe('-18,3')
    expect(tempText(null)).toBe(EMPTY_TEMP)
    expect(EMPTY_TEMP).toBe('Sin lectura')
  })
})

describe('export', () => {
  const rows = [row({ temp: 4.25, speedKmh: 40.4, ignition: true }), row({ id: 2 })]
  const meta = {
    unitName: 'Camión 5',
    from: '2026-03-02T00:00',
    to: '2026-03-02T12:00',
    summary: summarizeTemperature(rows),
    positions: rows.length,
    hasTemp: true,
  }

  it('builds the pdf grid in header order', () => {
    const grid = routePdfRows(rows, true)
    expect(ROUTE_HEAD).toHaveLength(6)
    expect(grid[0]).toHaveLength(ROUTE_HEAD.length)
    expect(grid[0].slice(1)).toEqual(['40', tempText(4.25), 'Sí', '-34.600000, -58.400000', ''])
    expect(grid[1].slice(1, 4)).toEqual(['0', 'Sin lectura', '—'])
  })

  it('builds the xlsx sheets with numeric temperature and an empty cell when missing', () => {
    const [route, summary] = routeSheets(meta, rows)
    expect(route.columns).toHaveLength(ROUTE_HEAD.length + 2)
    expect(route.rows).toHaveLength(2)
    expect(route.rows[0][2]).toMatchObject({ value: 4.25, type: Number })
    expect(route.rows[1][2]).toBe('')
    expect(summary.rows.map((r) => r[0])).toEqual(expect.arrayContaining(['Unidad', 'Desde', 'Hasta', 'Posiciones', 'Temp. mínima (°C)']))
  })

  it('describes the header lines with unit, range and temperature summary', () => {
    const lines = routeSummaryLines(meta)
    expect(lines[0]).toBe('Unidad: Camión 5')
    expect(lines[1]).toBe('Período: 02/03/2026 00:00 a 02/03/2026 12:00')
    expect(lines.join('\n')).toContain('Temperatura: mín 4,3 · máx 4,3 · prom 4,3 °C')
    expect(routeSummaryLines({ ...meta, summary: null }).join('\n')).toContain('Sin lecturas de temperatura')
  })
})

describe('temperature edge cases', () => {
  const read = (celsius: number | null) => routeTemperature(unit(), position({ temp1: celsius }))

  it.each([
    ['zero is a valid reading', 0, 0],
    ['negative', -18.5, -18.5],
    ['lower bound', -60, -60],
    ['upper bound', 130, 130],
    ['just below the lower bound', -60.1, null],
    ['just above the upper bound', 130.1, null],
  ])('%s', (_name, input, expected) => {
    expect(read(input)).toBe(expected)
  })

  it('applies scale and offset of the configured source', () => {
    const u = unit({ 'gauge.temp.source': 'io10', 'gauge.temp.scale': 0.1, 'gauge.temp.offset': -2 })
    expect(routeTemperature(u, position({ attributes: { io10: 85 } }))).toBeCloseTo(6.5)
  })

  it.each([['Infinity'], ['-Infinity'], ['NaN'], ['']])('rejects the raw value %j', (raw) => {
    const u = unit({ 'gauge.temp.source': 'io10' })
    expect(routeTemperature(u, position({ temp1: 5, attributes: { io10: raw } }))).toBeNull()
  })

  it('rejects non-finite numbers', () => {
    const u = unit({ 'gauge.temp.source': 'io10' })
    expect(routeTemperature(u, position({ attributes: { io10: Infinity } }))).toBeNull()
    expect(routeTemperature(u, position({ attributes: { io10: NaN } }))).toBeNull()
  })

  it('does not fall back to temp1 when the configured source has no valid value', () => {
    const u = unit({ 'gauge.temp.source': 'io10' })
    expect(routeTemperature(u, position({ temp1: 5, attributes: {} }))).toBeNull()
  })

  it('keeps 0 °C in the row, the summary and the xlsx numeric cell', () => {
    const rows = buildRouteRows(unit(), [position({ temp1: 0 })])
    expect(rows[0].temp).toBe(0)
    expect(summarizeTemperature(rows)).toEqual({ min: 0, max: 0, avg: 0, readings: 1, positions: 1 })
    expect(routeXlsxRows(rows, true)[0][2]).toMatchObject({ value: 0, type: Number })
  })

  it('shows an all-invalid row as "Sin lectura" and an empty xlsx cell', () => {
    const rows = buildRouteRows(unit(), [position({ temp1: 999 })])
    expect(tempText(rows[0].temp)).toBe('Sin lectura')
    expect(routePdfRows(rows, true)[0][2]).toBe('Sin lectura')
    expect(routeXlsxRows(rows, true)[0][2]).toBe('')
  })
})

describe('timezone (America/Argentina/Buenos_Aires)', () => {
  it('runs in the pinned zone', () => {
    expect(new Date('2026-03-02T12:00:00Z').getTimezoneOffset()).toBe(180)
  })

  it('writes the local clock time in the xlsx date cell', () => {
    const cell = routeXlsxRows([row({ time: '2026-03-03T02:30:00.000Z' })], true)[0][0] as { value: Date }
    expect(cell.value.toISOString()).toBe('2026-03-02T23:30:00.000Z')
  })

  it('names the file by local day when the range crosses midnight', () => {
    expect(exportFileName('recorrido', ['Camión 5'], '2026-03-02T23:30', '2026-03-03T00:30', 'xlsx')).toBe(
      'recorrido_Camión_5_20260302-20260303.xlsx',
    )
  })

  it('gives the exact range messages', () => {
    const same = '2026-03-02T10:00'
    expect(routeRangeError('1', same, same)).toBe('La fecha "hasta" debe ser posterior a "desde".')
    expect(routeRangeError('1', '2026-03-02T10:00', '2026-03-01T10:00')).toBe('La fecha "hasta" debe ser posterior a "desde".')
    expect(routeRangeError('1', 'x', '2026-03-01T10:00')).toBe('Fechas no válidas.')
    expect(routeRangeError('1', '2026-03-01T00:00', '2026-03-09T00:00')).toBe('El rango máximo es de 7 días.')
    expect(routeRangeError('', same, same)).toBe('Elegí una unidad.')
  })
})

describe('xlsx coordinates', () => {
  it('keeps separate numeric Latitud and Longitud columns after Dirección, even with an address', () => {
    const r = row({ temp: 4, address: 'Calle 1', location: 'Calle 1', lat: -34.123456, lng: -58.654321 })
    const [route] = routeSheets({ unitName: 'U', from: '2026-03-02T00:00', to: '2026-03-02T01:00', summary: null, positions: 1, hasTemp: true }, [r])
    expect(route.columns.map((c) => c.header)).toEqual(['Fecha/hora', 'Velocidad (km/h)', 'Temperatura (°C)', 'Encendido', 'Dirección', 'Latitud', 'Longitud', 'Evento'])
    expect(route.rows[0].slice(4, 7)).toEqual(['Calle 1', expect.objectContaining({ value: -34.123456, type: Number }), expect.objectContaining({ value: -58.654321, type: Number })])
  })
})

describe('PDF row cap', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => row({ id: i }))

  it('keeps everything up to the cap', () => {
    const r = many(PDF_MAX_ROWS)
    expect(capForPdf(r)).toEqual({ rows: r, total: PDF_MAX_ROWS, note: null })
  })

  it('keeps only the first rows over the cap and says so', () => {
    const out = capForPdf(many(PDF_MAX_ROWS + 5))
    expect(out.rows).toHaveLength(PDF_MAX_ROWS)
    expect(out.rows[0].id).toBe(0)
    expect(out.total).toBe(PDF_MAX_ROWS + 5)
    expect(out.note).toBe('PDF limitado a 20.000 de 20.005 posiciones; el Excel incluye todas')
    expect(pdfLimitNote(25000)).toBe('PDF limitado a 20.000 de 25.000 posiciones; el Excel incluye todas')
  })
})

describe('hasTemperatureSensor', () => {
  const configured = { 'gauge.temp.source': 'io10' }
  const reading = position({ temp1: 4 })
  const silent = position({ temp1: null })

  it.each([
    ['configured and visible, no readings', configured, [silent], true],
    ['configured and visible, with readings', configured, [{ ...silent, attributes: { io10: 5 } }], true],
    ['configured but hidden, no readings', { ...configured, 'gauge.temp.hidden': true }, [silent], false],
    ['configured but hidden, with readings', { ...configured, 'gauge.temp.hidden': true }, [{ ...silent, attributes: { io10: 5 } }], true],
    ['no config, with a valid reading', {}, [silent, reading], true],
    ['no config, only invalid readings', {}, [position({ temp1: 999 })], false],
    ['nothing at all', {}, [], false],
    ['configured and visible, empty route', configured, [], true],
  ])('%s', (_name, attributes, positions, expected) => {
    expect(hasTemperatureSensor(unit(attributes), positions as Position[])).toBe(expected)
  })
})

describe('report without a temperature sensor', () => {
  const rows = [row({ temp: null }), row({ id: 2, temp: null })]
  const meta = { unitName: 'Camión 5', from: '2026-03-02T00:00', to: '2026-03-02T12:00', summary: null, positions: 2, hasTemp: false }

  it('drops the Temperatura column from the head', () => {
    expect(routeHead(false)).toEqual(['Fecha/hora', 'Velocidad (km/h)', 'Encendido', 'Dirección', 'Evento'])
    expect(routeHead(true)).toEqual(ROUTE_HEAD)
  })

  it('drops the column from the pdf and xlsx rows', () => {
    expect(routePdfRows(rows, false)[0]).toEqual([expect.any(String), '0', '—', '-34.600000, -58.400000', ''])
    expect(routeXlsxRows(rows, false)[0]).toHaveLength(7)
  })

  it('has no temperature column or Resumen rows in the xlsx', () => {
    const [route, summary] = routeSheets(meta, rows)
    expect(route.columns.map((c) => c.header)).toEqual(['Fecha/hora', 'Velocidad (km/h)', 'Encendido', 'Dirección', 'Latitud', 'Longitud', 'Evento'])
    const labels = summary.rows.map((r) => String(r[0]))
    expect(labels).toEqual(['Unidad', 'Desde', 'Hasta', 'Posiciones'])
  })

  it('has no temperature line in the pdf header', () => {
    const text = routeSummaryLines(meta).join('\n')
    expect(text).not.toMatch(/emperatura/)
    expect(routeSummaryLines(meta)).toHaveLength(3)
  })

  it('keeps the column and the silent-sensor line when the sensor exists but has no readings', () => {
    const lines = routeSummaryLines({ ...meta, hasTemp: true })
    expect(lines.join('\n')).toContain('Sin lecturas de temperatura')
  })
})
