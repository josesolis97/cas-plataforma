import type { Unit } from '@/api'
import type { OptionGroup } from '@/components/comboboxLogic'
import { ALL_UNITS, GROUP_PREFIX } from './useCatalog'

const byName = (a: string, b: string) => a.localeCompare(b, 'es', { numeric: true })

interface Params {
  units: Pick<Unit, 'id' | 'name' | 'groupId'>[]
  groupNames: Map<number, string>
  groups: boolean
  all: boolean
}

/** Opciones del selector de unidad: "todas", grupos completos, unidades por grupo y al final las sin grupo (sin encabezado) */
export function buildUnitGroups({ units, groupNames, groups, all }: Params): OptionGroup[] {
  const out: OptionGroup[] = []
  if (all) out.push({ options: [{ value: ALL_UNITS, label: 'Todas las unidades' }] })
  if (groups && groupNames.size > 0) {
    const sorted = [...groupNames].sort(([, a], [, b]) => byName(a, b))
    out.push({
      label: 'Grupos completos (incluye subgrupos)',
      options: sorted.map(([id, name]) => ({ value: `${GROUP_PREFIX}${id}`, label: `Grupo ${name}`, keywords: name })),
    })
  }
  const map = new Map<string, OptionGroup['options']>()
  for (const u of units) {
    const g = (u.groupId && groupNames.get(u.groupId)) || ''
    map.set(g, [...(map.get(g) ?? []), { value: String(u.id), label: u.name, keywords: g }])
  }
  const entries = [...map].sort(([a], [b]) => (!a ? 1 : !b ? -1 : byName(a, b)))
  for (const [label, options] of entries) out.push({ label: label || undefined, options })
  return out
}
