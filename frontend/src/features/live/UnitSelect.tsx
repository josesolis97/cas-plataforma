import { useMemo } from 'react'
import type { Unit } from '@/api'
import { Select } from '@/components/ui/input'
import { ALL_UNITS, GROUP_PREFIX, useGroupNames, useGroups } from './useCatalog'
import { useUnitRows } from './useUnitRows'

interface Props {
  id: string
  value: string
  onChange: (value: string) => void
  /** Ofrecer también grupos completos, con el valor "group:<id>" */
  groups?: boolean
  /** Ofrecer "todas las unidades" (valor "all") en lugar de obligar a elegir */
  all?: boolean
}

/** Selector de unidad, agrupadas por grupo; las que no tienen grupo van al final sin encabezado */
export function UnitSelect({ id, value, onChange, groups = false, all = false }: Props) {
  const rows = useUnitRows()
  const groupNames = useGroupNames(useGroups().data)
  const sortedGroups = useMemo(
    () => [...groupNames].sort(([, a], [, b]) => a.localeCompare(b, 'es', { numeric: true })),
    [groupNames],
  )

  const options = useMemo(() => {
    const map = new Map<string, Unit[]>()
    for (const { unit } of rows) {
      const g = (unit.groupId && groupNames.get(unit.groupId)) || ''
      map.set(g, [...(map.get(g) ?? []), unit])
    }
    return [...map.entries()].sort(([a], [b]) => (!a ? 1 : !b ? -1 : a.localeCompare(b, 'es', { numeric: true })))
  }, [rows, groupNames])

  const items = (units: Unit[]) =>
    units.map((u) => (
      <option key={u.id} value={u.id}>
        {u.name}
      </option>
    ))

  return (
    <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} required={!all}>
      {all ? (
        <option value={ALL_UNITS}>Todas las unidades</option>
      ) : (
        <option value="">{groups ? 'Elegí una unidad o un grupo…' : 'Elegí una unidad…'}</option>
      )}
      {groups && sortedGroups.length > 0 && (
        <optgroup label="Grupos completos (incluye subgrupos)">
          {sortedGroups.map(([groupId, name]) => (
            <option key={groupId} value={`${GROUP_PREFIX}${groupId}`}>
              Grupo {name}
            </option>
          ))}
        </optgroup>
      )}
      {options.map(([group, units]) =>
        group ? (
          <optgroup key={group} label={group}>
            {items(units)}
          </optgroup>
        ) : (
          items(units)
        ),
      )}
    </Select>
  )
}
