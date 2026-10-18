import type { Group } from '../api/types'

export const childrenByParent = (groups: Group[]) => {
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

/** True when making `parentId` the parent of `id` would loop: the group itself or one of its descendants */
export const wouldCreateCycle = (id: number, parentId: number, groups: Group[]) => parentId === id || descendantIds(id, groups).has(parentId)
