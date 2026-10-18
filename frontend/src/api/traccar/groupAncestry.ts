import type { Group } from '../types'

/** Group ids from the own group up to the root, following parentId; cycle-safe and depth-capped (no network). */
export function groupAncestry(groupId: number | null | undefined, groups: Group[], maxDepth = 10): number[] {
  const byId = new Map(groups.map((g) => [g.id, g]))
  const chain: number[] = []
  const seen = new Set<number>()
  let current = groupId ? byId.get(groupId) : undefined
  while (current && !seen.has(current.id) && chain.length < maxDepth) {
    seen.add(current.id)
    chain.push(current.id)
    current = current.parentId ? byId.get(current.parentId) : undefined
  }
  return chain
}
