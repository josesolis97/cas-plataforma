import type { ReportedAttribute, SensorInput, SensorMode, SensorValue } from './service'

// Pure rules of the unit sensor form. Keep in step with cas-wait/src/sensorRoutes.ts.

export const MAX_KEY = 64
export const MAX_VALUE = 64
/** Largest absolute number the service accepts as a value */
export const MAX_NUMBER = 1e15
const KEY = /^[A-Za-z_][A-Za-z0-9_]*$/

export const MODE_LABEL: Record<SensorMode, string> = { rising: 'Cuando cambia a', equals: 'Cuando es igual a' }
export const MODE_HINT: Record<SensorMode, string> = {
  rising: 'Se activa cuando el valor cambia y pasa a ser este. Necesita haber visto antes otro valor.',
  equals: 'Se activa enseguida si el valor ya coincide cuando la unidad entra en la geocerca.',
}
export const DEFAULT_MODE: SensorMode = 'rising'

export interface SensorForm {
  key: string
  mode: SensorMode
  /** Booleans are 'true' / 'false' */
  value: string
}

export const EMPTY_FORM: SensorForm = { key: '', mode: DEFAULT_MODE, value: '' }

const textOf = (v: SensorValue) => String(v)

/** The value to preselect for an attribute: the opposite of a boolean (a door that is closed fires when it opens), else empty */
export function defaultValueFor(attr: ReportedAttribute | undefined): string {
  return attr && typeof attr.value === 'boolean' ? textOf(!attr.value) : ''
}

/** Form for a freshly picked attribute: mode kept, value preselected from what the unit reports now */
export function pickAttribute(form: SensorForm, key: string, attrs: ReportedAttribute[]): SensorForm {
  return { ...form, key, value: defaultValueFor(attrs.find((a) => a.key === key)) }
}

export function formOf(saved: SensorInput | null | undefined): SensorForm {
  return saved ? { key: saved.attributeKey, mode: saved.mode, value: textOf(saved.value) } : EMPTY_FORM
}

/** 'boolean' | 'number' | 'string' when the unit reports the key, else null (typed by what was written) */
export const typeOf = (key: string, attrs: ReportedAttribute[]) => attrs.find((a) => a.key === key)?.type ?? null

export type FormResult = { ok: true; input: SensorInput } | { ok: false; field: 'key' | 'value'; message: string }

export function toInput(form: SensorForm, attrs: ReportedAttribute[]): FormResult {
  const key = form.key.trim()
  if (!key) return { ok: false, field: 'key', message: 'Elegí el atributo que mide el sensor.' }
  if (key.length > MAX_KEY || !KEY.test(key))
    return { ok: false, field: 'key', message: `La clave usa letras, números y guion bajo, hasta ${MAX_KEY} caracteres, y no empieza con número.` }
  const text = form.value.trim()
  if (!text) return { ok: false, field: 'value', message: 'Indicá el valor que activa el sensor.' }
  const type = typeOf(key, attrs)
  let value: SensorValue
  if (type === 'boolean' || (type === null && (text === 'true' || text === 'false'))) {
    if (text !== 'true' && text !== 'false') return { ok: false, field: 'value', message: 'El valor debe ser verdadero o falso.' }
    value = text === 'true'
  } else if (type === 'number' || (type === null && Number.isFinite(Number(text)))) {
    const n = Number(text)
    if (!Number.isFinite(n) || Math.abs(n) > MAX_NUMBER) return { ok: false, field: 'value', message: 'El valor debe ser un número de hasta 15 cifras.' }
    value = n
  } else {
    if (text.length > MAX_VALUE) return { ok: false, field: 'value', message: `El valor admite hasta ${MAX_VALUE} caracteres.` }
    value = text
  }
  return { ok: true, input: { attributeKey: key, mode: form.mode, value } }
}

/** "true" / "12.6" / "abc" for the picker, with a cut for long strings */
export const sample = (v: SensorValue, truncated = false) => {
  const t = textOf(v)
  return t.length > 24 ? `${t.slice(0, 24)}…` : truncated ? `${t}…` : t
}

/** A cut sample is not the real value, so such an attribute cannot be offered for an `equals` target */
export const pickable = (attr: ReportedAttribute, mode: SensorMode) => !(attr.truncated && mode === 'equals')

/**
 * Whether the unit itself keeps positions without GPS fix (Traccar attribute `filter.invalid` = false). Traccar reads it per
 * device, then group, then server: only the device level is visible here, so "false" means "not set on the unit".
 */
export const keepsInvalidFixes = (attributes: Record<string, unknown> | undefined) => {
  const v = attributes?.['filter.invalid']
  return v === false || (typeof v === 'string' && v.trim().toLowerCase() === 'false')
}
