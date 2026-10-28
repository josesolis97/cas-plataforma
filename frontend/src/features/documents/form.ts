import type { DocInput, DocView } from './service'
import { docTypeMeta, type DocType } from './status'

// State, validation and payload of the document form, kept apart from the component so they are testable.

export interface FormState {
  type: DocType
  /** "Sin vencimiento": the document carries no date */
  noExpiry: boolean
  /** YYYY-MM-DD, as an <input type="date"> yields it */
  expiresOn: string
  number: string
  issuer: string
  notes: string
}

/** Same limits as the server, in characters */
export const LIMITS = { number: 64, issuer: 120, notes: 500 } as const

export const textLength = (s: string) => [...s.trim()].length

export function initialForm({ doc, type }: { doc?: DocView; type?: DocType }): FormState {
  if (doc) {
    return {
      type: doc.type,
      noExpiry: doc.expiresOn === null,
      expiresOn: doc.expiresOn ?? '',
      number: doc.number ?? '',
      issuer: doc.issuer ?? '',
      notes: doc.notes ?? '',
    }
  }
  return { type: type ?? 'VTV', noExpiry: false, expiresOn: '', number: '', issuer: '', notes: '' }
}

const realDate = (s: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (!m) return false
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const date = new Date(Date.UTC(y, mo - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d
}

export type FormErrors = Partial<Record<'expiresOn' | 'number' | 'issuer' | 'notes', string>>

export function formErrors(f: FormState): FormErrors {
  const errors: FormErrors = {}
  if (!f.noExpiry) {
    if (!f.expiresOn) errors.expiresOn = 'Ingresá la fecha de vencimiento o marcá «Sin vencimiento».'
    else if (!realDate(f.expiresOn)) errors.expiresOn = 'La fecha no es válida.'
  }
  if (textLength(f.number) > LIMITS.number) errors.number = `El número no puede superar los ${LIMITS.number} caracteres.`
  if (docTypeMeta(f.type).issuer && textLength(f.issuer) > LIMITS.issuer) errors.issuer = `El emisor no puede superar los ${LIMITS.issuer} caracteres.`
  if (textLength(f.notes) > LIMITS.notes) errors.notes = `Las notas no pueden superar los ${LIMITS.notes} caracteres.`
  return errors
}

const orNull = (s: string) => s.trim() || null

/** Body for POST (create) or PATCH (edit). Blank text is sent as null so an edit clears it. */
export function toInput(f: FormState, mode: 'create' | 'edit'): DocInput {
  const input: DocInput = {
    ...(mode === 'create' ? { type: f.type } : {}),
    expiresOn: f.noExpiry ? null : f.expiresOn,
    number: orNull(f.number),
    notes: orNull(f.notes),
  }
  if (docTypeMeta(f.type).issuer) input.issuer = orNull(f.issuer)
  return input
}
