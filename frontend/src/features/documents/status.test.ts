import { describe, expect, it } from 'vitest'
import { alertCount, alertLabel, daysText, DOC_TYPES, formatExpiry, isAlert, STATUS_META, type ExpiryStatus } from './status'

const ALL: ExpiryStatus[] = ['vigente', 'proximo', 'critico', 'vencido', 'no_expiry', 'missing']

describe('STATUS_META', () => {
  it('has a Spanish label for each of the six statuses', () => {
    expect(ALL.map((s) => STATUS_META[s].label)).toEqual([
      'Vigente',
      'Próximo a vencer',
      'Crítico',
      'Vencido',
      'Sin vencimiento',
      'Falta cargar',
    ])
  })

  it('shows Sin vencimiento and Falta cargar in the neutral tone', () => {
    expect(STATUS_META.no_expiry.tone).toBe('neutral')
    expect(STATUS_META.missing.tone).toBe('neutral')
  })
})

describe('DOC_TYPES', () => {
  it('lists VTV, Seguro and ANMAT in order, with the issuer only on ANMAT', () => {
    expect(DOC_TYPES.map((t) => t.label)).toEqual(['VTV', 'Seguro', 'ANMAT'])
    expect(DOC_TYPES.filter((t) => t.issuer).map((t) => t.type)).toEqual(['ANMAT'])
  })
})

describe('daysText', () => {
  it.each([
    [12, 'Vence en 12 días'],
    [1, 'Vence mañana'],
    [0, 'Vence hoy'],
    [-1, 'Vencido hace 1 día'],
    [-3, 'Vencido hace 3 días'],
  ])('%i days -> %s', (days, text) => {
    expect(daysText(days)).toBe(text)
  })

  it('has no text without a day count', () => {
    expect(daysText(null)).toBeNull()
  })
})

describe('formatExpiry', () => {
  it('writes the calendar date day-first without touching timezones', () => {
    expect(formatExpiry('2026-03-01')).toBe('01/03/2026')
    expect(formatExpiry('2027-12-31')).toBe('31/12/2027')
  })

  it('returns a dash for no date', () => {
    expect(formatExpiry(null)).toBe('—')
  })
})

describe('isAlert / alertCount', () => {
  it('only proximo, critico and vencido alert', () => {
    expect(ALL.filter(isAlert)).toEqual(['proximo', 'critico', 'vencido'])
  })

  it('counts alerting items and ignores missing and no_expiry', () => {
    expect(alertCount(ALL.map((status) => ({ status })))).toBe(3)
  })
})

describe('alertLabel', () => {
  it('agrees in number', () => {
    expect(alertLabel(1)).toBe('1 documento por vencer o vencido')
    expect(alertLabel(3)).toBe('3 documentos por vencer o vencidos')
  })
})
