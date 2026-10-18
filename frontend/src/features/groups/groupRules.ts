import type { Group } from '@/api'
import { errorText } from '@/lib/errors'
import { NAME_MAX } from '@/lib/names'

export interface GroupUsage {
  devices: number
  childGroups: number
}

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

/**
 * Error text for a group name, or null when it is valid. Duplicates are checked among siblings only
 * (same parent): the same name may live under different parents. `selfId` excludes the group being edited.
 */
export function validateGroupName(name: string, groups: Group[], selfId?: number, parentId: number | null = null): string | null {
  const clean = name.trim()
  if (!clean) return 'Ingresá un nombre para el grupo.'
  if (clean.length > NAME_MAX) return `El nombre admite hasta ${NAME_MAX} caracteres.`
  const taken = groups.some((g) => g.id !== selfId && (g.parentId ?? null) === parentId && g.name.trim().toLowerCase() === clean.toLowerCase())
  return taken ? 'Ya existe un grupo con ese nombre en el mismo nivel.' : null
}

const childrenByParent = (groups: Group[]) => {
  const map = new Map<number, Group[]>()
  for (const g of groups) if (g.parentId) map.set(g.parentId, [...(map.get(g.parentId) ?? []), g])
  return map
}

/** Ids of every group below `id` at any depth; the visited set guards against cycles in corrupt data */
export function descendantIds(id: number, groups: Group[]): Set<number> {
  const children = childrenByParent(groups)
  const found = new Set<number>()
  const pending = [id]
  for (let cur = pending.pop(); cur !== undefined; cur = pending.pop()) {
    for (const c of children.get(cur) ?? []) {
      if (found.has(c.id)) continue
      found.add(c.id)
      pending.push(c.id)
    }
  }
  return found
}

/** Full path of a group ("Clientes / Logística"); stops on cycles */
function pathName(g: Group, byId: Map<number, Group>) {
  const parts: string[] = []
  const seen = new Set<number>()
  for (let cur: Group | undefined = g; cur && !seen.has(cur.id); cur = cur.parentId ? byId.get(cur.parentId) : undefined) {
    seen.add(cur.id)
    parts.unshift(cur.name)
  }
  return parts.join(' / ')
}

/** Options of the parent select: "Sin grupo padre" first, then every group by full path except the edited one and its descendants */
export function parentOptions(groups: Group[], editingId?: number) {
  const byId = new Map(groups.map((g) => [g.id, g]))
  const blocked = editingId === undefined ? new Set<number>() : new Set([editingId, ...descendantIds(editingId, groups)])
  const rest = groups
    .filter((g) => !blocked.has(g.id))
    .map((g) => ({ value: String(g.id), label: pathName(g, byId) }))
    .sort((a, b) => a.label.localeCompare(b.label, 'es'))
  return [{ value: '', label: 'Sin grupo padre' }, ...rest]
}

export interface GroupRow {
  group: Group
  depth: number
}

/** Flat list in tree order: parents first, siblings by name; groups whose parent is not visible go at the root */
export function groupTree(groups: Group[]): GroupRow[] {
  const ids = new Set(groups.map((g) => g.id))
  const children = childrenByParent(groups)
  const byName = (a: Group, b: Group) => a.name.localeCompare(b.name, 'es')
  const rows: GroupRow[] = []
  const seen = new Set<number>()
  const walk = (list: Group[], depth: number) => {
    for (const group of [...list].sort(byName)) {
      if (seen.has(group.id)) continue
      seen.add(group.id)
      rows.push({ group, depth })
      walk(children.get(group.id) ?? [], depth + 1)
    }
  }
  walk(groups.filter((g) => !g.parentId || !ids.has(g.parentId)), 0)
  // Datos con ciclos (A dentro de B dentro de A): ningún grupo queda oculto, así se puede corregir desde acá
  walk(groups.filter((g) => !seen.has(g.id)), 0)
  return rows
}

/** Groups ordered by full name; returns a new array */
export const sortGroups = (groups: Group[], fullNames: Map<number, string>) =>
  [...groups].sort((a, b) => (fullNames.get(a.id) ?? a.name).localeCompare(fullNames.get(b.id) ?? b.name, 'es'))

/** Options of the vehicle group select: "Sin grupo" first, then groups by full name */
export function groupOptions(groups: Group[], fullNames: Map<number, string>) {
  const rest = sortGroups(groups, fullNames).map((g) => ({ value: String(g.id), label: fullNames.get(g.id) ?? g.name }))
  return [{ value: '', label: 'Sin grupo' }, ...rest]
}

/** Value of the group select to a group id; the empty option means "Sin grupo" */
export const parseGroupChoice = (value: string): number | null => (value ? Number(value) : null)

/** Query keys that go stale when the group of a vehicle changes (inherited alerts and driver links) */
export const afterGroupChangeInvalidations = (unitId: number) =>
  [
    ['web-alerts', 'unit', unitId],
    ['unit-drivers', unitId],
  ] as const
