import { describe, expect, it } from 'vitest'
import { arrivalText, departureText, dwellText, stopTempText } from './format'

describe('dwellText', () => {
  it('formats minutes, hours and sub-minute stays', () => {
    expect(dwellText(0.4)).toBe('menos de 1 min')
    expect(dwellText(5)).toBe('5 min')
    expect(dwellText(59.6)).toBe('1 h')
    expect(dwellText(65)).toBe('1 h 5 min')
    expect(dwellText(120)).toBe('2 h')
  })
})

describe('arrivalText / departureText', () => {
  const iso = '2026-11-24T10:00:00.000Z'
  it('formats the instant when it is a real arrival or departure', () => {
    expect(arrivalText(iso, false)).toMatch(/^24\/11\/2026 \d{2}:\d{2}$/)
    expect(departureText(iso, false)).toMatch(/^24\/11\/2026 \d{2}:\d{2}$/)
  })
  it('says the stay began before the trip when the arrival is clipped, hiding the clipped instant', () => {
    expect(arrivalText(iso, true)).toBe('desde antes del inicio del viaje')
    expect(departureText(iso, true)).toBe('hasta después del fin del viaje')
  })
  it('shows a dash when there is no instant', () => {
    expect(arrivalText(null, false)).toBe('—')
    expect(departureText(null, false)).toBe('—')
  })
})

describe('stopTempText', () => {
  it('labels the average as time-weighted and counts segments, not samples', () => {
    const t = stopTempText({ segments: 3, min: 2, max: 5, avg: 3.456, gapMinutes: 0 })
    expect(t).toContain('promedio ponderado por tiempo')
    expect(t).toContain('3,5 °C')
    expect(t).toContain('mín 2 °C')
    expect(t).toContain('máx 5 °C')
    expect(t).toContain('3 tramos')
    expect(t).not.toMatch(/muestra/i)
  })
  it('uses the singular for one segment', () => {
    expect(stopTempText({ segments: 1, min: 4, max: 4, avg: 4, gapMinutes: 0 })).toContain('1 tramo')
    expect(stopTempText({ segments: 1, min: 4, max: 4, avg: 4, gapMinutes: 0 })).not.toContain('1 tramos')
  })
  it('mentions minutes without a reading when the stay had gaps', () => {
    expect(stopTempText({ segments: 2, min: 1, max: 2, avg: 1.5, gapMinutes: 12 })).toContain('12 min sin lectura')
  })
  it('says "Sin datos" when there is no valid reading or no temperature at all', () => {
    expect(stopTempText({ segments: 0, min: null, max: null, avg: null, gapMinutes: 30 })).toBe('Sin datos')
    expect(stopTempText(null)).toBe('Sin datos')
  })
})
