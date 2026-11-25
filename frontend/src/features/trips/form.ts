import type { Remito, RemitoInput, RemitoPatch, TripStop } from './service'

// State, validation and payload of the trip and remito forms, kept apart from the components so they are testable.
// The limits mirror cas-docs (trips-validate.ts, trips-store.ts); the server enforces them again.

export const MAX_STOPS = 25
export const MAX_LINES = 100
export const MAX_QUANTITY = 1_000_000
export const TEMP_MIN = -40
export const TEMP_MAX = 60
const MAX_PAST_START_MS = 72 * 3_600_000
/** Tolerated device/server clock skew for "not in the future" */
const SKEW_MS = 60_000

/** Same limits as the server, in characters */
export const LIMITS = { notes: 500, number: 64, customer: 120, destination: 120, product: 120, unit: 16, lot: 64 } as const

/** Field path (`number`, `lines[2].quantity`, `startedAt`…) to its message; empty when valid */
export type FormErrors = Record<string, string>

const length = (s: string) => [...s.trim()].length

/** Decimal as typed in a Spanish keyboard (comma or dot); null when it is blank or not a plain number */
export function parseDecimal(raw: string): number | null {
  const s = raw.trim()
  if (!/^-?\d+(?:[.,]\d+)?$/.test(s)) return null
  return Number(s.replace(',', '.'))
}

/** Value of an `<input type="datetime-local">` (local time) as an ISO instant; empty means "now" (undefined) */
export function localInputToIso(value: string): string | undefined {
  if (value === '') return undefined
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? value : d.toISOString()
}

export interface OpenTripForm {
  /** ISO instant, or '' to start now */
  startedAt: string
  /** Geofence ids in planned order */
  stopIds: number[]
}

export function validateOpenTrip(form: OpenTripForm, now: Date): FormErrors {
  const errors: FormErrors = {}
  if (form.startedAt !== '') {
    const ms = Date.parse(form.startedAt)
    if (Number.isNaN(ms)) errors.startedAt = 'La fecha de inicio no es válida.'
    else if (ms > now.getTime() + SKEW_MS) errors.startedAt = 'El inicio no puede estar en el futuro.'
    else if (ms < now.getTime() - MAX_PAST_START_MS) errors.startedAt = 'El inicio no puede ser de hace más de 72 horas.'
  }
  if (form.stopIds.length > MAX_STOPS) errors.stops = `Un viaje admite hasta ${MAX_STOPS} paradas.`
  else if (new Set(form.stopIds).size !== form.stopIds.length) errors.stops = 'Hay geocercas repetidas: cada parada debe ser distinta.'
  return errors
}

export interface OpenTripDialogValues {
  /** Selected unit id as typed in the select, '' when none */
  deviceId: string
  /** Raw datetime-local value, '' for "now" */
  startedAtLocal: string
  notes: string
  stopIds: number[]
}

/** Everything the open-trip dialog checks before sending. Unsupported geofences are NOT an error: they only warn. */
export function validateOpenTripDialog(v: OpenTripDialogValues, now: Date): FormErrors {
  const errors = validateOpenTrip({ startedAt: localInputToIso(v.startedAtLocal) ?? '', stopIds: v.stopIds }, now)
  if (v.deviceId === '') errors.deviceId = 'Elegí una unidad.'
  if (length(v.notes) > LIMITS.notes) errors.notes = `Máximo ${LIMITS.notes} caracteres.`
  return errors
}

export interface LineForm {
  product: string
  quantity: string
  unit: string
  lot: string
  tempMin: string
  tempMax: string
}

export interface RemitoForm {
  number: string
  customer: string
  destination: string
  notes: string
  /** null is trip-level ("Sin parada") */
  stopId: number | null
  lines: LineForm[]
}

export const emptyLine = (): LineForm => ({ product: '', quantity: '', unit: '', lot: '', tempMin: '', tempMax: '' })
export const emptyRemitoForm = (): RemitoForm => ({ number: '', customer: '', destination: '', notes: '', stopId: null, lines: [] })

const tooLong = (limit: number) => `Máximo ${limit} caracteres.`

function validateLine(l: LineForm, path: string, errors: FormErrors) {
  if (length(l.product) === 0) errors[`${path}.product`] = 'Indicá el producto.'
  else if (length(l.product) > LIMITS.product) errors[`${path}.product`] = tooLong(LIMITS.product)

  const q = parseDecimal(l.quantity)
  if (q === null || q <= 0 || q > MAX_QUANTITY) errors[`${path}.quantity`] = 'La cantidad debe ser mayor que 0 y no superar 1.000.000.'
  if (length(l.unit) > LIMITS.unit) errors[`${path}.unit`] = tooLong(LIMITS.unit)
  if (length(l.lot) > LIMITS.lot) errors[`${path}.lot`] = tooLong(LIMITS.lot)

  const hasMin = l.tempMin.trim() !== ''
  const hasMax = l.tempMax.trim() !== ''
  if (hasMin !== hasMax) {
    errors[`${path}.${hasMin ? 'tempMax' : 'tempMin'}`] = hasMin ? 'Cargá también la temperatura máxima.' : 'Cargá también la temperatura mínima.'
    return
  }
  if (!hasMin) return
  const min = parseDecimal(l.tempMin)
  const max = parseDecimal(l.tempMax)
  if (min === null) errors[`${path}.tempMin`] = 'No es un número válido.'
  else if (min < TEMP_MIN || min > TEMP_MAX) errors[`${path}.tempMin`] = `Entre ${TEMP_MIN} y ${TEMP_MAX} °C.`
  if (max === null) errors[`${path}.tempMax`] = 'No es un número válido.'
  else if (max < TEMP_MIN || max > TEMP_MAX) errors[`${path}.tempMax`] = `Entre ${TEMP_MIN} y ${TEMP_MAX} °C.`
  if (min !== null && max !== null && !errors[`${path}.tempMin`] && !errors[`${path}.tempMax`] && min > max) errors[`${path}.tempMin`] = 'La mínima no puede superar la máxima.'
}

export function validateRemito(form: RemitoForm): FormErrors {
  const errors: FormErrors = {}
  if (length(form.number) === 0) errors.number = 'Indicá el número de remito.'
  else if (length(form.number) > LIMITS.number) errors.number = tooLong(LIMITS.number)
  if (length(form.customer) === 0) errors.customer = 'Indicá el cliente.'
  else if (length(form.customer) > LIMITS.customer) errors.customer = tooLong(LIMITS.customer)
  if (length(form.destination) > LIMITS.destination) errors.destination = tooLong(LIMITS.destination)
  if (length(form.notes) > LIMITS.notes) errors.notes = tooLong(LIMITS.notes)
  if (form.lines.length > MAX_LINES) errors.lines = `Un remito admite hasta ${MAX_LINES} líneas.`
  else form.lines.forEach((l, i) => validateLine(l, `lines[${i}]`, errors))
  return errors
}

const textOrNull = (s: string) => s.trim() || null

/** Payload of a VALID form (run `validateRemito` first): trimmed text, blanks as null, numbers parsed */
export function toRemitoInput(form: RemitoForm): RemitoInput {
  return {
    number: form.number.trim(),
    customer: form.customer.trim(),
    destination: textOrNull(form.destination),
    notes: textOrNull(form.notes),
    stopId: form.stopId,
    lines: form.lines.map((l) => ({
      product: l.product.trim(),
      quantity: parseDecimal(l.quantity)!,
      unit: textOrNull(l.unit),
      lot: textOrNull(l.lot),
      tempMin: parseDecimal(l.tempMin),
      tempMax: parseDecimal(l.tempMax),
    })),
  }
}

/** Value of the stop select -> stop id; the empty option ("Sin parada") is the trip-level link, null */
export const parseStopSelect = (value: string): number | null => (value === '' ? null : Number(value))

/** Payload of an edit: `stopId` only when it changed, so an untouched link is never re-sent (the server would treat it as a link write) */
export function remitoPatch(original: Remito, form: RemitoForm): RemitoPatch {
  const { stopId, ...rest } = toRemitoInput(form)
  return stopId === original.stopId ? rest : { ...rest, stopId }
}

/** New order after moving the item at `from` to `to` (planner reorder); the input is untouched and a bad index changes nothing */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const out = [...items]
  if (from === to || from < 0 || to < 0 || from >= out.length || to >= out.length) return out
  const [item] = out.splice(from, 1)
  out.splice(to, 0, item!)
  return out
}

const numText = (n: number | null) => (n === null ? '' : String(n))

/** Editable text fields of a stored remito (the edit form starts from them) */
export function remitoToForm(r: Remito): RemitoForm {
  return {
    number: r.number,
    customer: r.customer,
    destination: r.destination ?? '',
    notes: r.notes ?? '',
    stopId: r.stopId,
    lines: r.lines.map((l) => ({ product: l.product, quantity: numText(l.quantity), unit: l.unit ?? '', lot: l.lot ?? '', tempMin: numText(l.tempMin), tempMax: numText(l.tempMax) })),
  }
}

export interface StopChoice {
  /** '' is trip-level; otherwise the stop id */
  value: string
  label: string
}

/** Options of the "stop" selector of a remito: trip-level first, then the planned stops in order */
export function stopChoices(stops: readonly Pick<TripStop, 'id' | 'position' | 'name'>[]): StopChoice[] {
  const planned = [...stops].sort((a, b) => a.position - b.position).map((s, i) => ({ value: String(s.id), label: `${i + 1}. ${s.name}` }))
  return [{ value: '', label: 'Sin parada' }, ...planned]
}

const MAX_TRIP_MS = 7 * 24 * 3_600_000

/** Message when the end typed in the close dialog cannot be sent; null when it is fine. Blank means "now". */
export function validateClose(endedAtLocal: string, startedAt: string, now: Date): string | null {
  const iso = localInputToIso(endedAtLocal)
  if (iso === undefined) return null
  const end = Date.parse(iso)
  if (Number.isNaN(end)) return 'La fecha de fin no es válida.'
  if (end > now.getTime() + SKEW_MS) return 'El fin no puede estar en el futuro.'
  const start = Date.parse(startedAt)
  if (end < start) return 'El fin no puede ser anterior al inicio.'
  if (end - start > MAX_TRIP_MS) return 'El viaje no puede durar más de 7 días.'
  return null
}
