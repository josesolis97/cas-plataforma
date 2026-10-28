// Presentation of document statuses. The server owns the math (status, days left, Buenos Aires day boundary):
// the client only maps what it receives to labels, colors and wording. It never recomputes a status.

export type DocType = 'VTV' | 'SEGURO' | 'ANMAT'
export type DocStatus = 'vigente' | 'proximo' | 'critico' | 'vencido' | 'no_expiry'
export type ExpiryStatus = DocStatus | 'missing'

export interface DocTypeMeta {
  type: DocType
  label: string
  /** Only ANMAT documents carry an issuer */
  issuer: boolean
}

/** Display order of the document types; the server decides which types exist */
export const DOC_TYPES: readonly DocTypeMeta[] = [
  { type: 'VTV', label: 'VTV', issuer: false },
  { type: 'SEGURO', label: 'Seguro', issuer: false },
  { type: 'ANMAT', label: 'ANMAT', issuer: true },
]

export const docTypeMeta = (type: DocType): DocTypeMeta => DOC_TYPES.find((t) => t.type === type)!

export type Tone = 'ok' | 'warn' | 'critical' | 'expired' | 'neutral'

export const STATUS_META: Record<ExpiryStatus, { label: string; tone: Tone; color: string }> = {
  vigente: { label: 'Vigente', tone: 'ok', color: '#34d399' },
  proximo: { label: 'Próximo a vencer', tone: 'warn', color: '#fbbf24' },
  critico: { label: 'Crítico', tone: 'critical', color: '#fb923c' },
  vencido: { label: 'Vencido', tone: 'expired', color: '#f87171' },
  no_expiry: { label: 'Sin vencimiento', tone: 'neutral', color: '#8b98ab' },
  missing: { label: 'Falta cargar', tone: 'neutral', color: '#8b98ab' },
}

const plural = (n: number) => `${n} ${n === 1 ? 'día' : 'días'}`

/** "Vence en 12 días", "Vence hoy", "Vencido hace 3 días"; null when the document has no day count */
export function daysText(daysLeft: number | null): string | null {
  if (daysLeft === null) return null
  if (daysLeft < 0) return `Vencido hace ${plural(-daysLeft)}`
  if (daysLeft === 0) return 'Vence hoy'
  if (daysLeft === 1) return 'Vence mañana'
  return `Vence en ${plural(daysLeft)}`
}

/** YYYY-MM-DD to DD/MM/YYYY, by string: a calendar date has no timezone */
export function formatExpiry(expiresOn: string | null): string {
  if (!expiresOn) return '—'
  const [y, m, d] = expiresOn.split('-')
  return `${d}/${m}/${y}`
}

/** Alerting statuses: the ones a person has to act on. missing and no_expiry never alert. */
export const isAlert = (s: ExpiryStatus): boolean => s === 'proximo' || s === 'critico' || s === 'vencido'

export const alertCount = (items: readonly { status: ExpiryStatus }[]): number => items.filter((i) => isAlert(i.status)).length

/** Accessible name of the shell indicator */
export const alertLabel = (n: number): string =>
  n === 1 ? '1 documento por vencer o vencido' : `${n} documentos por vencer o vencidos`
