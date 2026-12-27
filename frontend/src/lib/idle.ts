import type { Group } from '@/api'

/**
 * Minutos del control de ralentí que aplican a una unidad: los de su grupo o, si no tiene, los del grupo
 * ancestro más cercano que lo tenga activado. undefined si ninguno lo tiene (o sin grupo).
 */
export function idleMinutesFor(groupId: number | null | undefined, groups: Group[] | undefined): number | undefined {
  if (!groupId || !groups) return undefined
  const byId = new Map(groups.map((g) => [g.id, g]))
  const seen = new Set<number>()
  for (let g = byId.get(groupId); g && !seen.has(g.id); g = g.parentId === null ? undefined : byId.get(g.parentId)) {
    seen.add(g.id)
    if (g.idleMinutes !== undefined) return g.idleMinutes
  }
  return undefined
}
