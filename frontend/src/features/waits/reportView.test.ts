import { describe, expect, it } from 'vitest'
import type { WaitReportRow } from './service'
import {
  REPORT_HEAD,
  TRUNCATED_NOTICE,
  baWallClock,
  PDF_CONFIRM_ROWS,
  endReasonText,
  formatBaDateTime,
  formatHm,
  reportDisplayRows,
  reportPdfRows,
  pdfConfirmMessage,
  reportRangeError,
  reportXlsxRows,
} from './reportView'

const row = (over: Partial<WaitReportRow> = {}): WaitReportRow => ({
  id: 1,
  status: 'closed',
  deviceId: 1,
  deviceName: 'Alfa',
  geofenceId: 10,
  geofenceName: 'Dock',
  startedAt: '2026-10-27T13:00:00.000Z',
  sensorAt: '2026-10-27T13:25:00.000Z',
  endedAt: '2026-10-27T14:05:00.000Z',
  waitMinutes: 25,
  operationMinutes: 40,
  thresholdMin: 20,
  exceeded: true,
  sinOperacion: false,
  lowConfidence: false,
  endReason: 'exit',
  ...over,
})

describe('formatHm', () => {
  it.each([
    [0, '0:00'],
    [5, '0:05'],
    [75, '1:15'],
    [600, '10:00'],
    [1440, '24:00'],
  ])('%i min -> %s', (min, text) => expect(formatHm(min)).toBe(text))
})

describe('Buenos Aires time', () => {
  it('writes the Buenos Aires wall clock whatever the device zone is (23:30 local is 02:30Z of the next day)', () => {
    expect(formatBaDateTime('2026-10-28T02:30:00.000Z')).toBe('27/10/2026 23:30')
    expect(formatBaDateTime('2026-10-28T03:00:00.000Z')).toBe('28/10/2026 00:00')
    expect(baWallClock('2026-10-28T02:30:45.000Z')).toBe('2026-10-27T23:30:45')
  })
})

describe('reportRangeError', () => {
  it('accepts a range of 92 days inclusive and a single day', () => {
    expect(reportRangeError('2026-01-01', '2026-04-02')).toBeNull()
    expect(reportRangeError('2026-10-27', '2026-10-27')).toBeNull()
  })
  it('refuses empty, reversed and too wide ranges, saying why', () => {
    expect(reportRangeError('', '2026-10-27')).toMatch(/fechas/i)
    expect(reportRangeError('2026-10-28', '2026-10-27')).toMatch(/posterior|anterior/)
    expect(reportRangeError('2026-01-01', '2026-04-03')).toMatch(/92 días/)
  })
})

describe('endReasonText', () => {
  it('names the two non-exit reasons and says nothing for a normal exit', () => {
    expect(endReasonText('closed_by_config')).toBe('Control desactivado')
    expect(endReasonText('device_removed')).toBe('Unidad dada de baja')
    expect(endReasonText('exit')).toBeNull()
    expect(endReasonText(null)).toBeNull()
  })
})

describe('the ten columns', () => {
  it('has exactly ten headers', () => {
    expect(REPORT_HEAD).toEqual([
      'Unidad',
      'Geocerca',
      'Entrada',
      'Hora de sensor',
      'Salida',
      'Espera (h:mm)',
      'Operación (h:mm)',
      'Límite (h:mm)',
      'Superada',
      'Sin operación',
    ])
  })

  it('PDF rows carry the ten columns as text in Buenos Aires time, with h:mm durations', () => {
    expect(reportPdfRows([row()])).toEqual([['Alfa', 'Dock', '27/10/2026 10:00', '27/10/2026 10:25', '27/10/2026 11:05', '0:25', '0:40', '0:20', 'Sí', 'No']])
  })

  it('blanks what does not apply: an open wait has no exit, a unit without sensor has no sensor time or operation', () => {
    const open = row({ status: 'open', endedAt: null, endReason: null, sensorAt: null, operationMinutes: null, exceeded: false })
    expect(reportPdfRows([open])).toEqual([['Alfa', 'Dock', '27/10/2026 10:00', '', '', '0:25', '', '0:20', 'No', 'No']])
  })

  it('a sin_operacion wait shows the flag and no operation', () => {
    const [r] = reportPdfRows([row({ sensorAt: null, operationMinutes: null, sinOperacion: true, waitMinutes: 65 })])
    expect([r![5], r![6], r![9]]).toEqual(['1:05', '', 'Sí'])
  })

  it('XLSX rows keep durations numeric (sortable) and dates as Date cells at the Buenos Aires wall clock', () => {
    const [r] = reportXlsxRows([row()])
    expect(r).toHaveLength(10)
    expect(r![0]).toBe('Alfa')
    expect(r![2]).toMatchObject({ type: Date, value: new Date('2026-10-27T10:00:00Z') })
    expect(r![4]).toMatchObject({ type: Date, value: new Date('2026-10-27T11:05:00Z') })
    expect(r![5]).toMatchObject({ type: Number, format: '[h]:mm', value: 25 / 1440 })
    expect(r![6]).toMatchObject({ type: Number, value: 40 / 1440 })
    expect(r![7]).toMatchObject({ type: Number, value: 20 / 1440 })
    expect([r![8], r![9]]).toEqual(['Sí', 'No'])
  })

  it('XLSX blanks are empty strings', () => {
    const [r] = reportXlsxRows([row({ status: 'open', endedAt: null, sensorAt: null, operationMinutes: null })])
    expect([r![3], r![4], r![6]]).toEqual(['', '', ''])
  })
})

describe('reportDisplayRows (the screen)', () => {
  it('flags the exceeded, sin operación, approximate and end reason indicators next to the same ten values', () => {
    const [plain, flagged] = reportDisplayRows([
      row({ exceeded: false, endReason: 'exit' }),
      row({ id: 2, lowConfidence: true, sinOperacion: true, endReason: 'closed_by_config' }),
    ])
    expect(plain!.flags).toEqual([])
    expect(plain!.over).toBe(false)
    expect(flagged!.over).toBe(true)
    expect(flagged!.flags).toEqual(['Aproximada', 'Control desactivado'])
    expect(flagged!.cells).toHaveLength(10)
  })

  it('shows a dash for what does not apply on screen', () => {
    const [r] = reportDisplayRows([row({ status: 'open', endedAt: null, endReason: null, sensorAt: null, operationMinutes: null })])
    expect([r!.cells[3], r!.cells[4], r!.cells[6]]).toEqual(['—', '—', '—'])
  })
})

describe('truncated notice', () => {
  it('is the agreed wording', () => {
    expect(TRUNCATED_NOTICE).toBe('Resultado truncado: se muestran las 5000 esperas más recientes. Acotá el período o los filtros.')
  })
})

describe('pdfConfirmMessage', () => {
  it('asks nothing up to 2000 rows', () => {
    expect(PDF_CONFIRM_ROWS).toBe(2000)
    expect(pdfConfirmMessage(2000)).toBeNull()
    expect(pdfConfirmMessage(10)).toBeNull()
  })
  it('warns above 2000 rows that the PDF takes a while and suggests the Excel', () => {
    expect(pdfConfirmMessage(2001)).toBe('El PDF de 2.001 esperas puede tardar un rato. El Excel es más rápido. ¿Generar el PDF igual?')
    expect(pdfConfirmMessage(5000)).toMatch(/5\.000 esperas/)
  })
})
