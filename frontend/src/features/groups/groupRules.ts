import type { Group } from '@/api'

export interface GroupUsage {
  devices: number
  childGroups: number
}

export const NAME_MAX = 128

export const BLOCKED_COPY = 'Este grupo todavía tiene unidades o subgrupos. Movelos a otro grupo antes de eliminarlo.'

export const deleteCopy = (name: string) =>
  `¿Eliminar el grupo «${name}»? Las alertas, geocercas y conductores asignados a este grupo dejarán de aplicarse.`

/** A group with devices or child groups cannot be deleted */
export const groupBlocked = (u: GroupUsage) => u.devices > 0 || u.childGroups > 0

/** Collapsible panel sections fetch only while expanded */
export const shouldFetch = (open: boolean) => open

export type DeleteState =
  | { phase: 'checking' | 'ready' | 'rechecking' | 'blocked' | 'deleting' | 'done' }
  | { phase: 'error' | 'failed'; message: string }

export type DeleteEvent =
  | { type: 'checked'; usage: GroupUsage }
  | { type: 'checkFailed'; message: string }
  | { type: 'retry' }
  | { type: 'confirm' }
  | { type: 'deleted' }
  | { type: 'deleteFailed'; message: string }

/**
 * Delete guard: check when the dialog opens, check again right before the DELETE, and send it only if both
 * checks found the group empty. Every transition not listed leaves the state unchanged.
 */
export function deleteReducer(s: DeleteState, e: DeleteEvent): DeleteState {
  switch (e.type) {
    case 'checked':
      if (s.phase !== 'checking' && s.phase !== 'rechecking') return s
      if (groupBlocked(e.usage)) return { phase: 'blocked' }
      return { phase: s.phase === 'checking' ? 'ready' : 'deleting' }
    case 'checkFailed':
      return s.phase === 'checking' || s.phase === 'rechecking' ? { phase: 'error', message: e.message } : s
    case 'retry':
      return s.phase === 'error' ? { phase: 'checking' } : s
    case 'confirm':
      return s.phase === 'ready' || s.phase === 'failed' ? { phase: 'rechecking' } : s
    case 'deleted':
      return s.phase === 'deleting' ? { phase: 'done' } : s
    case 'deleteFailed':
      return s.phase === 'deleting' ? { phase: 'failed', message: e.message } : s
  }
}

export const canDelete = (s: DeleteState) => s.phase === 'ready' || s.phase === 'failed'

/** Error text for a group name, or null when it is valid; `selfId` excludes the group being renamed */
export function validateGroupName(name: string, groups: Group[], selfId?: number): string | null {
  const clean = name.trim()
  if (!clean) return 'Ingresá un nombre para el grupo.'
  if (clean.length > NAME_MAX) return `El nombre admite hasta ${NAME_MAX} caracteres.`
  const taken = groups.some((g) => g.id !== selfId && g.name.trim().toLowerCase() === clean.toLowerCase())
  return taken ? 'Ya existe un grupo con ese nombre.' : null
}

/** Options of the vehicle group select: "Sin grupo" first, then groups by full name */
export function groupOptions(groups: Group[], fullNames: Map<number, string>) {
  const rest = groups
    .map((g) => ({ value: String(g.id), label: fullNames.get(g.id) ?? g.name }))
    .sort((a, b) => a.label.localeCompare(b.label, 'es'))
  return [{ value: '', label: 'Sin grupo' }, ...rest]
}

/** Query keys that go stale when the group of a vehicle changes (inherited alerts and driver links) */
export const afterGroupChangeInvalidations = (unitId: number) =>
  [
    ['web-alerts', 'unit', unitId],
    ['unit-drivers', unitId],
  ] as const
