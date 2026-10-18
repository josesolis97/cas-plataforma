import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { api, type Group, type Unit } from '@/api'

// Datos que cambian poco: se piden una vez y se refrescan cada 5 minutos
const STALE = 5 * 60_000

export const useGroups = (enabled = true) =>
  useQuery({ queryKey: ['groups'], queryFn: api.getGroups, staleTime: STALE, enabled })
export const useGeofences = () => useQuery({ queryKey: ['geofences'], queryFn: api.getGeofences, staleTime: STALE })

/** Nombre completo de cada grupo incluyendo sus padres: "Clientes / Logística" */
export function useGroupNames(groups: Group[] | undefined) {
  return useMemo(() => {
    const byId = new Map((groups ?? []).map((g) => [g.id, g]))
    const names = new Map<number, string>()
    for (const g of byId.values()) {
      const parts: string[] = []
      const seen = new Set<number>()
      for (let cur: Group | undefined = g; cur && !seen.has(cur.id); cur = cur.parentId ? byId.get(cur.parentId) : undefined) {
        seen.add(cur.id)
        parts.unshift(cur.name)
      }
      names.set(g.id, parts.join(' / '))
    }
    return names
  }, [groups])
}

/** ¿El grupo (o alguno de sus padres) es el buscado? */
export function isInGroup(groupId: number | null, target: number, byId: Map<number, Group>) {
  const seen = new Set<number>()
  for (
    let g = groupId ? byId.get(groupId) : undefined;
    g && !seen.has(g.id);
    g = g.parentId ? byId.get(g.parentId) : undefined
  ) {
    if (g.id === target) return true
    seen.add(g.id)
  }
  return false
}

/** Valor de selector para un grupo completo: "group:<id>" (ver UnitSelect) */
export const GROUP_PREFIX = 'group:'
/** Valor de selector para todas las unidades */
export const ALL_UNITS = 'all'

/** Unidades que abarca un valor del selector: todas, las de un grupo (con subgrupos) o una sola */
export function unitsInTarget(units: Unit[], target: string, groupById: Map<number, Group>): Unit[] {
  if (target === ALL_UNITS) return units
  if (target.startsWith(GROUP_PREFIX)) {
    const groupId = Number(target.slice(GROUP_PREFIX.length))
    return units.filter((u) => isInGroup(u.groupId, groupId, groupById))
  }
  return units.filter((u) => u.id === Number(target))
}
