import { describe, expect, it } from 'vitest'
import {
  emptyLine, emptyRemitoForm, moveItem, remitoToForm, stopChoices, validateClose, LIMITS, localInputToIso, MAX_LINES, MAX_QUANTITY, MAX_STOPS, parseDecimal, parseStopSelect, remitoPatch, toRemitoInput, validateOpenTrip, validateOpenTripDialog, validateRemito,
  type LineForm, type RemitoForm,
} from './form'
import type { Remito, TripStop } from './service'

const NOW = new Date('2026-11-24T12:00:00.000Z')
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs).toISOString()
const H = 3_600_000

describe('validateOpenTrip', () => {
  it('accepts an empty form: the trip starts now with no stops', () => {
    expect(validateOpenTrip({ startedAt: '', stopIds: [] }, NOW)).toEqual({})
  })

  it('accepts a start in the past up to exactly 72 hours back, and not a millisecond more', () => {
    expect(validateOpenTrip({ startedAt: at(-72 * H), stopIds: [] }, NOW)).toEqual({})
    expect(validateOpenTrip({ startedAt: at(-72 * H - 1), stopIds: [] }, NOW).startedAt).toMatch(/72 horas/)
  })

  it('tolerates 60 s of clock skew into the future, not more', () => {
    expect(validateOpenTrip({ startedAt: at(60_000), stopIds: [] }, NOW)).toEqual({})
    expect(validateOpenTrip({ startedAt: at(60_001), stopIds: [] }, NOW).startedAt).toMatch(/futuro|futura/)
  })

  it('rejects a start that is not a date', () => {
    expect(validateOpenTrip({ startedAt: 'mañana', stopIds: [] }, NOW).startedAt).toMatch(/no es válida/)
  })

  it('accepts exactly 25 stops and rejects 26', () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => i + 1)
    expect(MAX_STOPS).toBe(25)
    expect(validateOpenTrip({ startedAt: '', stopIds: ids(25) }, NOW)).toEqual({})
    expect(validateOpenTrip({ startedAt: '', stopIds: ids(26) }, NOW).stops).toMatch(/25/)
  })

  it('rejects a repeated geofence', () => {
    expect(validateOpenTrip({ startedAt: '', stopIds: [1, 2, 1] }, NOW).stops).toMatch(/repetid/)
  })
})

describe('localInputToIso', () => {
  it('turns a datetime-local value into an ISO instant and an empty value into undefined', () => {
    expect(localInputToIso('2026-11-24T09:30')).toBe(new Date(2026, 10, 24, 9, 30).toISOString())
    expect(localInputToIso('')).toBeUndefined()
    expect(localInputToIso('garbage')).toBe('garbage')
  })
})

describe('parseDecimal', () => {
  it('reads dot and comma decimals, and rejects blanks and junk', () => {
    expect(parseDecimal('2.5')).toBe(2.5)
    expect(parseDecimal(' 2,5 ')).toBe(2.5)
    expect(parseDecimal('-4')).toBe(-4)
    expect(parseDecimal('')).toBeNull()
    expect(parseDecimal('   ')).toBeNull()
    expect(parseDecimal('abc')).toBeNull()
    expect(parseDecimal('1e3')).toBeNull()
    expect(parseDecimal('Infinity')).toBeNull()
  })
})

const line = (over: Partial<LineForm> = {}): LineForm => ({ ...emptyLine(), product: 'Leche', quantity: '10', ...over })
const remito = (over: Partial<RemitoForm> = {}): RemitoForm => ({ ...emptyRemitoForm(), number: 'R-1', customer: 'ACME', lines: [line()], ...over })

describe('validateRemito', () => {
  it('accepts a minimal remito', () => {
    expect(validateRemito(remito())).toEqual({})
    expect(validateRemito(remito({ lines: [] }))).toEqual({})
  })

  it('requires number and customer, and bounds every text by the server limits in characters', () => {
    expect(validateRemito(remito({ number: '  ', customer: '' }))).toMatchObject({ number: expect.any(String), customer: expect.any(String) })
    expect(validateRemito(remito({ number: 'x'.repeat(LIMITS.number) }))).toEqual({})
    expect(validateRemito(remito({ number: 'x'.repeat(LIMITS.number + 1) })).number).toMatch(/64/)
    expect(validateRemito(remito({ customer: 'x'.repeat(LIMITS.customer + 1) })).customer).toMatch(/120/)
    expect(validateRemito(remito({ destination: 'x'.repeat(LIMITS.destination + 1) })).destination).toMatch(/120/)
    expect(validateRemito(remito({ notes: 'x'.repeat(LIMITS.notes + 1) })).notes).toMatch(/500/)
    // 64 astral characters are 128 UTF-16 units but still within the limit
    expect(validateRemito(remito({ number: '😀'.repeat(64) }))).toEqual({})
  })

  it('accepts up to 100 lines and rejects 101', () => {
    expect(MAX_LINES).toBe(100)
    expect(validateRemito(remito({ lines: Array.from({ length: 100 }, () => line()) }))).toEqual({})
    expect(validateRemito(remito({ lines: Array.from({ length: 101 }, () => line()) })).lines).toMatch(/100/)
  })

  it('requires a product and a quantity greater than 0 and at most 1e6', () => {
    expect(validateRemito(remito({ lines: [line({ product: ' ' })] }))['lines[0].product']).toBeDefined()
    expect(MAX_QUANTITY).toBe(1_000_000)
    expect(validateRemito(remito({ lines: [line({ quantity: '1000000' })] }))).toEqual({})
    expect(validateRemito(remito({ lines: [line({ quantity: '1000001' })] }))['lines[0].quantity']).toBeDefined()
    expect(validateRemito(remito({ lines: [line({ quantity: '0' })] }))['lines[0].quantity']).toBeDefined()
    expect(validateRemito(remito({ lines: [line({ quantity: '-1' })] }))['lines[0].quantity']).toBeDefined()
    expect(validateRemito(remito({ lines: [line({ quantity: '' })] }))['lines[0].quantity']).toBeDefined()
    expect(validateRemito(remito({ lines: [line({ quantity: '0,5' })] }))).toEqual({})
  })

  it('reports the index of the failing line', () => {
    const errors = validateRemito(remito({ lines: [line(), line({ quantity: '0' }), line({ product: '' })] }))
    expect(Object.keys(errors).sort()).toEqual(['lines[1].quantity', 'lines[2].product'])
  })

  it('bounds unit and lot', () => {
    expect(validateRemito(remito({ lines: [line({ unit: 'x'.repeat(17) })] }))['lines[0].unit']).toMatch(/16/)
    expect(validateRemito(remito({ lines: [line({ lot: 'x'.repeat(65) })] }))['lines[0].lot']).toMatch(/64/)
  })

  it('needs both temperatures or none', () => {
    expect(validateRemito(remito({ lines: [line({ tempMin: '2' })] }))['lines[0].tempMax']).toMatch(/máxima/)
    expect(validateRemito(remito({ lines: [line({ tempMax: '8' })] }))['lines[0].tempMin']).toMatch(/mínima/)
    expect(validateRemito(remito({ lines: [line({ tempMin: '2', tempMax: '8' })] }))).toEqual({})
  })

  it('keeps temperatures within -40..60 with min <= max (equal is fine)', () => {
    expect(validateRemito(remito({ lines: [line({ tempMin: '-40', tempMax: '60' })] }))).toEqual({})
    expect(validateRemito(remito({ lines: [line({ tempMin: '-40.1', tempMax: '0' })] }))['lines[0].tempMin']).toMatch(/-40/)
    expect(validateRemito(remito({ lines: [line({ tempMin: '0', tempMax: '60,1' })] }))['lines[0].tempMax']).toMatch(/60/)
    expect(validateRemito(remito({ lines: [line({ tempMin: '5', tempMax: '5' })] }))).toEqual({})
    expect(validateRemito(remito({ lines: [line({ tempMin: '8', tempMax: '2' })] }))['lines[0].tempMin']).toMatch(/superar/)
    expect(validateRemito(remito({ lines: [line({ tempMin: 'frío', tempMax: '2' })] }))['lines[0].tempMin']).toBeDefined()
  })
})

describe('toRemitoInput', () => {
  it('trims, turns blanks into null and numbers into numbers', () => {
    const input = toRemitoInput(
      remito({ number: ' R-1 ', destination: '  ', notes: ' n ', stopId: 4, lines: [line({ unit: ' kg ', lot: '', tempMin: '2,5', tempMax: '8' })] }),
    )
    expect(input).toEqual({
      number: 'R-1', customer: 'ACME', destination: null, notes: 'n', stopId: 4,
      lines: [{ product: 'Leche', quantity: 10, unit: 'kg', lot: null, tempMin: 2.5, tempMax: 8 }],
    })
  })

  it('sends null temperatures when the range is blank and a null stop for a trip-level remito', () => {
    const input = toRemitoInput(remito())
    expect(input.stopId).toBeNull()
    expect(input.lines![0]).toMatchObject({ tempMin: null, tempMax: null })
  })
})

describe('moveItem', () => {
  it('moves an item to a new index, shifting the rest, without mutating the input', () => {
    const ids = [1, 2, 3, 4]
    expect(moveItem(ids, 0, 2)).toEqual([2, 3, 1, 4])
    expect(moveItem(ids, 3, 0)).toEqual([4, 1, 2, 3])
    expect(ids).toEqual([1, 2, 3, 4])
  })
  it('returns the same order for a no-op or an out-of-range move', () => {
    expect(moveItem([1, 2, 3], 1, 1)).toEqual([1, 2, 3])
    expect(moveItem([1, 2, 3], -1, 1)).toEqual([1, 2, 3])
    expect(moveItem([1, 2, 3], 0, 3)).toEqual([1, 2, 3])
  })
})

describe('validateOpenTripDialog', () => {
  const ok = { deviceId: '7', startedAtLocal: '', notes: '', stopIds: [] as number[] }

  it('accepts a unit with everything else left blank', () => {
    expect(validateOpenTripDialog(ok, NOW)).toEqual({})
  })

  it('asks for the unit', () => {
    expect(validateOpenTripDialog({ ...ok, deviceId: '' }, NOW)).toEqual({ deviceId: 'Elegí una unidad.' })
  })

  it('reuses the start and stops rules with the same messages', () => {
    const future = new Date(NOW.getTime() + 2 * H)
    const local = `${future.getFullYear()}-${String(future.getMonth() + 1).padStart(2, '0')}-${String(future.getDate()).padStart(2, '0')}T${String(future.getHours()).padStart(2, '0')}:${String(future.getMinutes()).padStart(2, '0')}`
    expect(validateOpenTripDialog({ ...ok, startedAtLocal: local }, NOW).startedAt).toMatch(/futuro/)
    expect(validateOpenTripDialog({ ...ok, stopIds: [1, 1] }, NOW).stops).toMatch(/repetidas/)
  })

  it('limits the notes in characters', () => {
    expect(validateOpenTripDialog({ ...ok, notes: 'x'.repeat(LIMITS.notes) }, NOW)).toEqual({})
    expect(validateOpenTripDialog({ ...ok, notes: 'x'.repeat(LIMITS.notes + 1) }, NOW).notes).toMatch(/500/)
  })
})

describe('remitoToForm', () => {
  const remito: Remito = {
    id: 7, tripId: 1, number: 'R-1', customer: 'ACME', destination: null, notes: 'frágil', stopId: 3, createdAt: '2026-03-01T00:00:00.000Z',
    createdBy: 1, updatedAt: null, updatedBy: null, files: [],
    lines: [{ id: 1, position: 0, product: 'Leche', quantity: 12.5, unit: 'kg', lot: null, tempMin: 2, tempMax: 8, coldChain: true }],
  }

  it('turns a stored remito into editable text fields', () => {
    expect(remitoToForm(remito)).toEqual({
      number: 'R-1', customer: 'ACME', destination: '', notes: 'frágil', stopId: 3,
      lines: [{ product: 'Leche', quantity: '12.5', unit: 'kg', lot: '', tempMin: '2', tempMax: '8' }],
    })
  })

  it('round-trips through validation and the payload without changes', () => {
    const form = remitoToForm(remito)
    expect(validateRemito(form)).toEqual({})
    expect(toRemitoInput(form).lines).toEqual([{ product: 'Leche', quantity: 12.5, unit: 'kg', lot: null, tempMin: 2, tempMax: 8 }])
  })

  it('keeps blank temperatures blank', () => {
    const form = remitoToForm({ ...remito, lines: [{ ...remito.lines[0]!, tempMin: null, tempMax: null }] })
    expect(form.lines[0]).toMatchObject({ tempMin: '', tempMax: '' })
  })
})

describe('stopChoices', () => {
  it('offers "Sin parada" first and then the planned stops in order', () => {
    const stops = [
      { id: 9, position: 1, name: 'B' },
      { id: 4, position: 0, name: 'A' },
    ] as TripStop[]
    expect(stopChoices(stops)).toEqual([
      { value: '', label: 'Sin parada' },
      { value: '4', label: '1. A' },
      { value: '9', label: '2. B' },
    ])
  })
})

describe('validateClose', () => {
  const start = '2026-11-22T12:00:00.000Z'

  it('accepts a blank end (the trip closes now)', () => {
    expect(validateClose('', start, NOW)).toBeNull()
  })

  it('accepts an end between the start and now', () => {
    expect(validateClose('2026-11-23T12:00', start, new Date('2026-11-24T12:00:00.000Z'))).toBeNull()
  })

  it('rejects an end before the start, in the future or invalid', () => {
    expect(validateClose('2026-11-21T12:00', start, NOW)).toBe('El fin no puede ser anterior al inicio.')
    expect(validateClose('2027-01-01T12:00', start, NOW)).toBe('El fin no puede estar en el futuro.')
    expect(validateClose('garbage', start, NOW)).toBe('La fecha de fin no es válida.')
  })

  it('rejects more than 7 days after the start, accepts exactly 7', () => {
    const now = new Date('2026-12-30T00:00:00.000Z')
    expect(validateClose(at(0), '2026-11-24T12:00:00.000Z', now)).toBeNull()
    const s = '2026-12-01T00:00:00.000Z'
    expect(validateClose('2026-12-08T00:00:00.000Z', s, now)).toBeNull()
    expect(validateClose('2026-12-08T00:00:01.000Z', s, now)).toBe('El viaje no puede durar más de 7 días.')
  })
})

describe('parseStopSelect', () => {
  it('maps "Sin parada" (empty value) to null and a stop id to its number', () => {
    expect(parseStopSelect('')).toBeNull()
    expect(parseStopSelect('4')).toBe(4)
  })

  it('feeds the payload: choosing "Sin parada" sends stopId null', () => {
    const form = { ...remitoToForm(base), stopId: parseStopSelect('') }
    expect(toRemitoInput(form).stopId).toBeNull()
  })
})

const base: Remito = {
  id: 7, tripId: 1, number: 'R-1', customer: 'ACME', destination: null, notes: null, stopId: 3, createdAt: '2026-03-01T00:00:00.000Z',
  createdBy: 1, updatedAt: null, updatedBy: null, files: [], lines: [],
}

describe('remitoPatch', () => {
  it('omits stopId when it did not change (the server keeps the link)', () => {
    const patch = remitoPatch(base, { ...remitoToForm(base), customer: 'Otro' })
    expect('stopId' in patch).toBe(false)
    expect(patch.customer).toBe('Otro')
  })

  it('omits stopId when an unlinked remito stays unlinked', () => {
    const r = { ...base, stopId: null }
    expect('stopId' in remitoPatch(r, remitoToForm(r))).toBe(false)
  })

  it('includes null when the link was cleared', () => {
    expect(remitoPatch(base, { ...remitoToForm(base), stopId: null }).stopId).toBeNull()
  })

  it('includes the new stop when the link moved', () => {
    expect(remitoPatch(base, { ...remitoToForm(base), stopId: 9 }).stopId).toBe(9)
  })
})
