import { fold } from '@/lib/search'
import type { ExpiryItem } from './service'
import { DOC_TYPES, type DocType, type ExpiryStatus } from './status'

// Filters of the Vencimientos page, kept apart from the component so they are testable. The server sorts the items;
// nothing here reorders them.

/** Order of the status chips; also the canonical order of the URL param */
export const STATUS_ORDER: readonly ExpiryStatus[] = ['vigente', 'proximo', 'critico', 'vencido', 'no_expiry', 'missing']

const canonical = (set: ReadonlySet<ExpiryStatus>): ExpiryStatus[] => STATUS_ORDER.filter((s) => set.has(s))

/** Where the shell indicator sends the user: the statuses that need action */
export const ALERTS_HREF = '/expiries?status=proximo,critico,vencido'

export const statusesParam = (statuses: readonly ExpiryStatus[]): string => statuses.join(',')

/** `?status=a,b`: unknown and repeated values are dropped. No param means no filter. */
export function parseStatuses(param: string | null): ExpiryStatus[] {
  const wanted = new Set((param ?? '').split(',').map((s) => s.trim()))
  return canonical(new Set(STATUS_ORDER.filter((s) => wanted.has(s))))
}

export function toggleStatus(selected: readonly ExpiryStatus[], status: ExpiryStatus): ExpiryStatus[] {
  const next = new Set(selected)
  if (!next.delete(status)) next.add(status)
  return canonical(next)
}

export const parseType = (param: string | null): DocType | '' => DOC_TYPES.find((t) => t.type === param)?.type ?? ''

export interface ExpiryFilters {
  /** Empty means every status */
  statuses: readonly ExpiryStatus[]
  /** Empty means every type */
  type: DocType | ''
  /** Part of the unit name */
  query: string
}

export function filterExpiries(items: readonly ExpiryItem[], { statuses, type, query }: ExpiryFilters): ExpiryItem[] {
  const q = fold(query)
  return items.filter(
    (i) => (statuses.length === 0 || statuses.includes(i.status)) && (!type || i.type === type) && (!q || fold(i.deviceName).includes(q)),
  )
}
