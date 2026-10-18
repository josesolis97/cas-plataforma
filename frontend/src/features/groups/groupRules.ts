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

export const errorText = (e: unknown) => (e instanceof Error ? e.message : 'No pudimos completar la acción. Intentá de nuevo más tarde.')

/** The two calls the delete flow needs; the dialog passes the real API and the mutation */
export interface DeleteApi {
  getGroupUsage: (id: number, opts: { all: true }) => Promise<GroupUsage>
  deleteGroup: (id: number) => Promise<unknown>
}

/** Runs the API call of a delete phase and returns the event for the reducer; never throws */
export async function runDeleteStep(phase: 'checking' | 'rechecking' | 'deleting', groupId: number, api: DeleteApi): Promise<DeleteEvent> {
  if (phase === 'deleting') {
    try {
      await api.deleteGroup(groupId)
      return { type: 'deleted' }
    } catch (e) {
      return { type: 'deleteFailed', message: errorText(e) }
    }
  }
  try {
    // `all` is safe for any user: they only get what they may see
    return { type: 'checked', usage: await api.getGroupUsage(groupId, { all: true }) }
  } catch (e) {
    return { type: 'checkFailed', message: errorText(e) }
  }
}

export const canDelete = (s: DeleteState) => s.phase === 'ready' || s.phase === 'failed'

/** Renaming to the same trimmed name changes nothing, so it must not send a PUT */
export const isUnchangedName = (name: string, current?: string) => current !== undefined && name.trim() === current.trim()

/** Error text for a group name, or null when it is valid; `selfId` excludes the group being renamed */
export function validateGroupName(name: string, groups: Group[], selfId?: number): string | null {
  const clean = name.trim()
  if (!clean) return 'Ingresá un nombre para el grupo.'
  if (clean.length > NAME_MAX) return `El nombre admite hasta ${NAME_MAX} caracteres.`
  const taken = groups.some((g) => g.id !== selfId && g.name.trim().toLowerCase() === clean.toLowerCase())
  return taken ? 'Ya existe un grupo con ese nombre.' : null
}

/** Groups ordered by full name; returns a new array */
export const sortGroups = (groups: Group[], fullNames: Map<number, string>) =>
  [...groups].sort((a, b) => (fullNames.get(a.id) ?? a.name).localeCompare(fullNames.get(b.id) ?? b.name, 'es'))

/** Options of the vehicle group select: "Sin grupo" first, then groups by full name */
export function groupOptions(groups: Group[], fullNames: Map<number, string>) {
  const rest = sortGroups(groups, fullNames).map((g) => ({ value: String(g.id), label: fullNames.get(g.id) ?? g.name }))
  return [{ value: '', label: 'Sin grupo' }, ...rest]
}

/** Query keys that go stale when the group of a vehicle changes (inherited alerts and driver links) */
export const afterGroupChangeInvalidations = (unitId: number) =>
  [
    ['web-alerts', 'unit', unitId],
    ['unit-drivers', unitId],
  ] as const
