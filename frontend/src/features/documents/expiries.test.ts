import { describe, expect, it } from 'vitest'
import { ALERTS_HREF, filterExpiries, parseStatuses, parseType, statusesParam, toggleStatus } from './expiries'
import type { ExpiryItem } from './service'

const doc = (deviceId: number, deviceName: string, type: 'VTV' | 'SEGURO' | 'ANMAT', status: 'vigente' | 'proximo' | 'critico' | 'vencido' | 'no_expiry'): ExpiryItem => ({
  kind: 'document',
  id: deviceId * 10,
  deviceId,
  deviceName,
  type,
  expiresOn: null,
  daysLeft: null,
  status,
  number: null,
  issuer: null,
  notes: null,
  file: null,
})
const missing = (deviceId: number, deviceName: string, type: 'VTV' | 'SEGURO' | 'ANMAT'): ExpiryItem => ({ kind: 'missing', deviceId, deviceName, type, status: 'missing', daysLeft: null })

const ITEMS = [
  doc(1, 'Furgón Renault Master', 'VTV', 'vencido'),
  doc(2, 'Camión Mercedes', 'SEGURO', 'critico'),
  doc(1, 'Furgón Renault Master', 'ANMAT', 'proximo'),
  doc(3, 'Utilitario Fiorino', 'VTV', 'vigente'),
  doc(3, 'Utilitario Fiorino', 'SEGURO', 'no_expiry'),
  missing(2, 'Camión Mercedes', 'VTV'),
]
const none = { statuses: [], type: '', query: '' } as const

describe('filterExpiries', () => {
  it('keeps every item, in the server order, when nothing is selected', () => {
    expect(filterExpiries(ITEMS, none)).toEqual(ITEMS)
  })

  it('filters by several statuses at once, without reordering', () => {
    const out = filterExpiries(ITEMS, { ...none, statuses: ['proximo', 'critico', 'vencido'] })
    expect(out.map((i) => i.status)).toEqual(['vencido', 'critico', 'proximo'])
  })

  it('can select the rows with no document or no date', () => {
    expect(filterExpiries(ITEMS, { ...none, statuses: ['missing'] })).toEqual([ITEMS[5]])
    expect(filterExpiries(ITEMS, { ...none, statuses: ['no_expiry'] })).toEqual([ITEMS[4]])
  })

  it('filters by type', () => {
    expect(filterExpiries(ITEMS, { ...none, type: 'VTV' }).map((i) => i.deviceId)).toEqual([1, 3, 2])
  })

  it('searches the unit name ignoring case and accents, and trims', () => {
    expect(filterExpiries(ITEMS, { ...none, query: '  FURGON ' }).map((i) => i.deviceId)).toEqual([1, 1])
    expect(filterExpiries(ITEMS, { ...none, query: 'camion' }).map((i) => i.deviceId)).toEqual([2, 2])
    expect(filterExpiries(ITEMS, { ...none, query: 'zzz' })).toEqual([])
  })

  it('combines the three filters', () => {
    const out = filterExpiries(ITEMS, { statuses: ['vencido', 'missing'], type: 'VTV', query: 'camion' })
    expect(out).toEqual([ITEMS[5]])
  })
})

describe('status param', () => {
  it('parses a comma list, in canonical order, dropping unknown and repeated values', () => {
    expect(parseStatuses('vencido,proximo,bogus,proximo')).toEqual(['proximo', 'vencido'])
    expect(parseStatuses('no_expiry,missing')).toEqual(['no_expiry', 'missing'])
  })

  it('trims blanks around each value and ignores empty entries', () => {
    expect(parseStatuses(' proximo , critico ,, ')).toEqual(['proximo', 'critico'])
    expect(parseStatuses(' , ,')).toEqual([])
  })

  it('is case sensitive: only the lowercase codes the app writes are valid', () => {
    expect(parseStatuses('VENCIDO,Proximo')).toEqual([])
    expect(parseStatuses('VENCIDO,vencido')).toEqual(['vencido'])
  })

  it('treats a missing or empty param as no filter', () => {
    expect(parseStatuses(null)).toEqual([])
    expect(parseStatuses('')).toEqual([])
  })

  it('round-trips through statusesParam', () => {
    expect(statusesParam(['proximo', 'critico'])).toBe('proximo,critico')
    expect(parseStatuses(statusesParam(['vencido', 'vigente']))).toEqual(['vigente', 'vencido'])
  })

  it('the indicator link selects exactly the alerting statuses', () => {
    expect(parseStatuses(new URL(ALERTS_HREF, 'http://x').searchParams.get('status'))).toEqual(['proximo', 'critico', 'vencido'])
    expect(ALERTS_HREF.startsWith('/expiries?')).toBe(true)
  })
})

describe('toggleStatus', () => {
  it('adds and removes, keeping the canonical order', () => {
    expect(toggleStatus(['vencido'], 'proximo')).toEqual(['proximo', 'vencido'])
    expect(toggleStatus(['proximo', 'vencido'], 'proximo')).toEqual(['vencido'])
    expect(toggleStatus([], 'missing')).toEqual(['missing'])
  })
})

describe('parseType', () => {
  it('accepts the known types only', () => {
    expect(parseType('ANMAT')).toBe('ANMAT')
    expect(parseType('bogus')).toBe('')
    expect(parseType(null)).toBe('')
    expect(parseType('')).toBe('')
    expect(parseType('vtv')).toBe('')
    expect(parseType(' VTV ')).toBe('')
  })
})
