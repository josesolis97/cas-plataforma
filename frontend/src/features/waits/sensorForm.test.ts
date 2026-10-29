import { describe, expect, it } from 'vitest'
import type { ReportedAttribute } from './service'
import { defaultValueFor, EMPTY_FORM, formOf, keepsInvalidFixes, pickable, pickAttribute, sample, toInput } from './sensorForm'

const attrs: ReportedAttribute[] = [
  { key: 'in1', value: true, type: 'boolean' },
  { key: 'power', value: 12.6, type: 'number' },
  { key: 'estado', value: 'CARGANDO', type: 'string' },
]

describe('preselected value', () => {
  it('is the opposite of a boolean reading: in1 true preselects false', () => {
    expect(defaultValueFor(attrs[0])).toBe('false')
    expect(defaultValueFor({ key: 'x', value: false, type: 'boolean' })).toBe('true')
  })
  it('is empty for numbers, strings and unknown keys', () => {
    expect(defaultValueFor(attrs[1])).toBe('')
    expect(defaultValueFor(attrs[2])).toBe('')
    expect(defaultValueFor(undefined)).toBe('')
  })
  it('picking an attribute keeps the mode and replaces the value', () => {
    expect(pickAttribute({ key: '', mode: 'equals', value: 'zzz' }, 'in1', attrs)).toEqual({ key: 'in1', mode: 'equals', value: 'false' })
    expect(pickAttribute({ key: 'in1', mode: 'rising', value: 'false' }, 'power', attrs).value).toBe('')
  })
})

describe('form', () => {
  it('starts on the rising mode ("Cuando cambia a")', () => {
    expect(EMPTY_FORM.mode).toBe('rising')
  })
  it('is built from the saved sensor', () => {
    expect(formOf({ attributeKey: 'in1', mode: 'rising', value: false })).toEqual({ key: 'in1', mode: 'rising', value: 'false' })
    expect(formOf(null)).toEqual(EMPTY_FORM)
  })
})

describe('toInput', () => {
  it('builds the config for unit 446: in1, rising, false', () => {
    expect(toInput({ key: 'in1', mode: 'rising', value: 'false' }, attrs)).toEqual({ ok: true, input: { attributeKey: 'in1', mode: 'rising', value: false } })
  })
  it('types the value by what the unit reports', () => {
    expect(toInput({ key: 'power', mode: 'equals', value: '12.5' }, attrs)).toMatchObject({ ok: true, input: { value: 12.5 } })
    expect(toInput({ key: 'estado', mode: 'equals', value: ' 12 ' }, attrs)).toMatchObject({ ok: true, input: { value: '12' } })
  })
  it('guesses the type of a key the unit does not report', () => {
    expect(toInput({ key: 'k', mode: 'equals', value: 'true' }, [])).toMatchObject({ input: { value: true } })
    expect(toInput({ key: 'k', mode: 'equals', value: '0' }, [])).toMatchObject({ input: { value: 0 } })
    expect(toInput({ key: 'k', mode: 'equals', value: 'abc' }, [])).toMatchObject({ input: { value: 'abc' } })
  })
  it.each([
    [{ key: '', mode: 'rising', value: 'x' }, 'key'],
    [{ key: '  ', mode: 'rising', value: 'x' }, 'key'],
    [{ key: '1abc', mode: 'rising', value: 'x' }, 'key'],
    [{ key: 'a b', mode: 'rising', value: 'x' }, 'key'],
    [{ key: 'a'.repeat(65), mode: 'rising', value: 'x' }, 'key'],
    [{ key: 'in1', mode: 'rising', value: '' }, 'value'],
    [{ key: 'in1', mode: 'rising', value: 'maybe' }, 'value'],
    [{ key: 'power', mode: 'equals', value: 'abc' }, 'value'],
    [{ key: 'estado', mode: 'equals', value: 'x'.repeat(65) }, 'value'],
    [{ key: 'power', mode: 'equals', value: '1000000000000001' }, 'value'],
    [{ key: 'power', mode: 'equals', value: '-1000000000000001' }, 'value'],
  ] as const)('refuses %j on the %s field', (form, field) => {
    const r = toInput({ ...form }, attrs)
    expect(r).toMatchObject({ ok: false, field })
  })
  it('accepts the 64 character boundaries', () => {
    expect(toInput({ key: 'a'.repeat(64), mode: 'equals', value: 'v'.repeat(64) }, []).ok).toBe(true)
  })
})

describe('sample', () => {
  it('cuts long text', () => {
    expect(sample(true)).toBe('true')
    expect(sample('x'.repeat(40))).toBe(`${'x'.repeat(24)}…`)
  })
})

describe('keepsInvalidFixes', () => {
  it('is true only when the unit has filter.invalid = false', () => {
    expect(keepsInvalidFixes({ 'filter.invalid': false })).toBe(true)
    expect(keepsInvalidFixes({ 'filter.invalid': 'false' })).toBe(true)
    expect(keepsInvalidFixes({ 'filter.invalid': ' FALSE ' })).toBe(true)
    expect(keepsInvalidFixes({ 'filter.invalid': true })).toBe(false)
    expect(keepsInvalidFixes({ 'filter.invalid': 'true' })).toBe(false)
    expect(keepsInvalidFixes({ 'filter.invalid': 0 })).toBe(false)
    expect(keepsInvalidFixes({})).toBe(false)
    expect(keepsInvalidFixes(undefined)).toBe(false)
  })
})

describe('pickable', () => {
  it('a truncated sample cannot be an equals target but is fine for the other mode', () => {
    const cut: ReportedAttribute = { key: 'x', value: 'a'.repeat(64), type: 'string', truncated: true }
    expect(pickable(cut, 'equals')).toBe(false)
    expect(pickable(cut, 'rising')).toBe(true)
    expect(pickable(attrs[2]!, 'equals')).toBe(true)
  })
  it('sample marks a cut value', () => {
    expect(sample('abc', true)).toBe('abc…')
  })
  it('accepts the 1e15 boundary', () => {
    expect(toInput({ key: 'power', mode: 'equals', value: '1000000000000000' }, attrs).ok).toBe(true)
  })
})
