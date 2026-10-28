import { describe, expect, it } from 'vitest'
import { formErrors, initialForm, LIMITS, toInput, type FormState } from './form'
import type { DocView } from './service'

const base = (over: Partial<FormState> = {}): FormState => ({
  type: 'VTV',
  noExpiry: false,
  expiresOn: '2027-03-01',
  number: '',
  issuer: '',
  notes: '',
  ...over,
})

const doc = (over: Partial<DocView> = {}): DocView => ({
  id: 1,
  deviceId: 1,
  type: 'ANMAT',
  expiresOn: '2027-03-01',
  daysLeft: 10,
  status: 'proximo',
  number: 'A-1',
  issuer: 'ANMAT SA',
  notes: 'n',
  file: null,
  ...over,
})

describe('initialForm', () => {
  it('starts empty with the requested type', () => {
    expect(initialForm({ type: 'SEGURO' })).toEqual(base({ type: 'SEGURO', expiresOn: '' }))
  })

  it('loads a document, and "Sin vencimiento" when it has no date', () => {
    expect(initialForm({ doc: doc() })).toEqual(base({ type: 'ANMAT', number: 'A-1', issuer: 'ANMAT SA', notes: 'n' }))
    expect(initialForm({ doc: doc({ expiresOn: null }) })).toMatchObject({ noExpiry: true, expiresOn: '' })
  })
})

describe('formErrors', () => {
  it('accepts a complete form', () => {
    expect(formErrors(base())).toEqual({})
  })

  it('requires a date unless "Sin vencimiento" is checked', () => {
    expect(formErrors(base({ expiresOn: '' })).expiresOn).toMatch(/Sin vencimiento/)
    expect(formErrors(base({ expiresOn: '', noExpiry: true }))).toEqual({})
  })

  it('rejects dates that do not exist', () => {
    expect(formErrors(base({ expiresOn: '2027-02-30' })).expiresOn).toBe('La fecha no es válida.')
    expect(formErrors(base({ expiresOn: '27-02-01' })).expiresOn).toBe('La fecha no es válida.')
  })

  it('ignores a typed date while "Sin vencimiento" is checked', () => {
    expect(formErrors(base({ expiresOn: 'garbage', noExpiry: true }))).toEqual({})
  })

  it('enforces the server limits in characters', () => {
    expect(formErrors(base({ number: 'x'.repeat(LIMITS.number + 1) })).number).toBeDefined()
    expect(formErrors(base({ number: 'x'.repeat(LIMITS.number) })).number).toBeUndefined()
    expect(formErrors(base({ type: 'ANMAT', issuer: 'x'.repeat(LIMITS.issuer + 1) })).issuer).toBeDefined()
    expect(formErrors(base({ notes: 'x'.repeat(LIMITS.notes + 1) })).notes).toBeDefined()
    // an emoji is one character for the server, not two UTF-16 units
    expect(formErrors(base({ notes: '😀'.repeat(LIMITS.notes) })).notes).toBeUndefined()
  })

  it('does not validate the issuer of types that have none', () => {
    expect(formErrors(base({ type: 'VTV', issuer: 'x'.repeat(500) })).issuer).toBeUndefined()
  })
})

describe('toInput', () => {
  it('sends the date, trimmed text and null for blanks', () => {
    expect(toInput(base({ number: ' 123 ', notes: '   ' }), 'create')).toEqual({
      type: 'VTV',
      expiresOn: '2027-03-01',
      number: '123',
      notes: null,
    })
  })

  it('sends a null date for "Sin vencimiento", which clears it on edit', () => {
    expect(toInput(base({ noExpiry: true }), 'edit').expiresOn).toBeNull()
  })

  it('never sends the type on edit', () => {
    expect('type' in toInput(base(), 'edit')).toBe(false)
  })

  it('sends the issuer only for ANMAT', () => {
    expect(toInput(base({ type: 'ANMAT', issuer: ' ANMAT SA ' }), 'create').issuer).toBe('ANMAT SA')
    expect('issuer' in toInput(base({ type: 'VTV', issuer: 'x' }), 'create')).toBe(false)
  })
})
