import { describe, expect, it } from 'vitest'
import { ApiError } from '@/api'
import { isRetryable, isRetryableError, messageForCode, messageForFieldErrors, RETRYABLE_CODES, TripsError } from './errors'

describe('isRetryable', () => {
  it('is true for the four transient codes, so the UI offers "Reintentar"', () => {
    for (const code of ['close_in_progress', 'close_busy', 'traccar_unavailable', 'stops_changed']) expect(isRetryable(code)).toBe(true)
    expect([...RETRYABLE_CODES].sort()).toEqual(['close_busy', 'close_in_progress', 'stops_changed', 'traccar_unavailable'])
  })

  it('is false for every other code, for unknown codes and for no code', () => {
    for (const code of ['trips_forbidden', 'readonly', 'trip_closed', 'trip_open_exists', 'trip_too_long', 'stop_duplicate', 'file_too_large', 'nope', '']) {
      expect(isRetryable(code)).toBe(false)
    }
    expect(isRetryable(undefined)).toBe(false)
    expect(isRetryable(null)).toBe(false)
  })
})

describe('isRetryableError', () => {
  it('reads the reason of a TripsError and ignores every other error', () => {
    expect(isRetryableError(new TripsError(503, 'close_busy', 'x'))).toBe(true)
    expect(isRetryableError(new TripsError(409, 'trip_closed', 'x'))).toBe(false)
    expect(isRetryableError(new ApiError(503, 'unavailable', 'x'))).toBe(false)
    expect(isRetryableError(new Error('x'))).toBe(false)
    expect(isRetryableError(undefined)).toBe(false)
  })
})

describe('messageForCode', () => {
  const CODES = [
    'trips_forbidden', 'readonly', 'trip_open_exists', 'trip_closed', 'close_in_progress', 'close_busy', 'traccar_unavailable', 'stops_changed',
    'trip_too_long', 'stop_duplicate', 'stop_has_remitos', 'too_many_stops', 'invalid_stop', 'invalid_order', 'unknown_geofence', 'too_many_files',
    'file_too_large', 'unsupported_file',
  ]

  it('has a Spanish message for every code the service answers', () => {
    for (const code of CODES) {
      const m = messageForCode(code)
      expect(m, code).toBeTruthy()
      expect(m, code).toMatch(/[ .]/)
    }
  })

  it('tells the user to retry on retryable codes only', () => {
    expect(messageForCode('close_in_progress')).toMatch(/probá de nuevo/i)
    expect(messageForCode('stops_changed')).toMatch(/recargá/i)
  })

  it('mentions the real limits', () => {
    expect(messageForCode('too_many_stops')).toContain('25')
    expect(messageForCode('too_many_files')).toContain('10')
    expect(messageForCode('file_too_large')).toContain('10 MB')
    expect(messageForCode('trip_too_long')).toContain('7 días')
  })

  it('maps body_too_large (413 with a JSON body) to a Spanish message', () => {
    expect(messageForCode('body_too_large')).toMatch(/demasiado grande|supera/i)
  })

  it('falls back to a generic message for unknown invalid_* codes and to undefined otherwise', () => {
    expect(messageForCode('invalid_whatever')).toMatch(/no son válidos/i)
    expect(messageForCode('something_else')).toBeUndefined()
  })
})

describe('messageForFieldErrors', () => {
  it('explains the first error by code and field', () => {
    expect(messageForFieldErrors([{ code: 'in_future', field: 'startedAt' }])).toMatch(/inicio.*futur/i)
    expect(messageForFieldErrors([{ code: 'in_future', field: 'endedAt' }])).toMatch(/fin.*futur/i)
    expect(messageForFieldErrors([{ code: 'too_old', field: 'startedAt' }])).toContain('72')
    expect(messageForFieldErrors([{ code: 'trip_too_long', field: 'endedAt' }])).toContain('7 días')
    expect(messageForFieldErrors([{ code: 'before_start', field: 'endedAt' }])).toMatch(/anterior/i)
    expect(messageForFieldErrors([{ code: 'too_many_lines', field: 'lines' }])).toContain('100')
    expect(messageForFieldErrors([{ code: 'invalid_quantity', field: 'lines[0].quantity' }])).toMatch(/cantidad/i)
    expect(messageForFieldErrors([{ code: 'range_required', field: 'from' }])).toMatch(/rango/i)
  })

  it('falls back to a generic message for an unknown code or an empty list', () => {
    expect(messageForFieldErrors([{ code: 'zzz', field: 'x' }])).toMatch(/no son válidos/i)
    expect(messageForFieldErrors([])).toMatch(/no son válidos/i)
  })
})
