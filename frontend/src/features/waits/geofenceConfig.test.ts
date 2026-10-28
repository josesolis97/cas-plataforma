import { describe, expect, it } from 'vitest'
import type { GeofenceArea } from '@/api'
import { parseThreshold, saveStep, shapeBlock, SHAPE_BLOCK_TEXT } from './geofenceConfig'

const circle: GeofenceArea = { shape: 'circle', center: [0, 0], radiusM: 50 }
const ring = [[0, 0], [0, 1], [1, 1]] as [number, number][]

describe('parseThreshold', () => {
  it.each([['1', 1], ['30', 30], ['1440', 1440], [' 45 ', 45]])('accepts %j', (text, n) => {
    expect(parseThreshold(text)).toEqual({ ok: true, value: n })
  })
  it.each(['', '  ', '0', '1441', '-5', '1.5', '1,5', 'abc', '1e2', '０', '30min'])('rejects %j', (text) => {
    expect(parseThreshold(text).ok).toBe(false)
  })
  it('explains the range', () => {
    const r = parseThreshold('0')
    expect(!r.ok && r.message).toMatch(/entre 1 y 1440/)
  })
})

describe('shapeBlock', () => {
  it('lets circles and single-ring polygons be controlled', () => {
    expect(shapeBlock('circle', circle)).toBeNull()
    expect(shapeBlock('circle', null)).toBeNull()
    expect(shapeBlock('polygon', { shape: 'polygon', rings: [ring] })).toBeNull()
    expect(shapeBlock('polygon', null)).toBeNull()
  })
  it('blocks routes and multi-ring polygons', () => {
    expect(shapeBlock('line', null)).toBe(SHAPE_BLOCK_TEXT)
    expect(shapeBlock('line', { shape: 'line', path: ring })).toBe(SHAPE_BLOCK_TEXT)
    expect(shapeBlock('polygon', { shape: 'polygon', rings: [ring, ring] })).toBe(SHAPE_BLOCK_TEXT)
  })
})

describe('saveStep: what the wait service must be told after the geofence is saved', () => {
  const off = { controlled: false, thresholdMin: null }
  it('does nothing while the stored state is unknown, or when the shape cannot be controlled', () => {
    expect(saveStep({ known: false, stored: off, controlled: true, threshold: '30', blocked: false })).toEqual({ kind: 'skip' })
    expect(saveStep({ known: true, stored: off, controlled: true, threshold: '30', blocked: true })).toEqual({ kind: 'skip' })
  })
  it('skips a toggle that stayed off', () => {
    expect(saveStep({ known: true, stored: off, controlled: false, threshold: '', blocked: false })).toEqual({ kind: 'skip' })
  })
  it('puts the config when it is on, even if unchanged (the geometry may have changed)', () => {
    expect(saveStep({ known: true, stored: { controlled: true, thresholdMin: 30 }, controlled: true, threshold: '30', blocked: false })).toEqual({
      kind: 'put',
      input: { controlled: true, thresholdMin: 30 },
    })
  })
  it('switches off a controlled geofence without sending a threshold', () => {
    expect(saveStep({ known: true, stored: { controlled: true, thresholdMin: 30 }, controlled: false, threshold: '30', blocked: false })).toEqual({
      kind: 'put',
      input: { controlled: false },
    })
  })
  it('refuses an invalid threshold while on', () => {
    const step = saveStep({ known: true, stored: off, controlled: true, threshold: '0', blocked: false })
    expect(step.kind).toBe('invalid')
  })
})
