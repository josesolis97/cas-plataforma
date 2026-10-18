import { useMemo } from 'react'
import { Combobox } from '@/components/Combobox'
import { useGroupNames, useGroups } from './useCatalog'
import { buildUnitGroups } from './unitOptions'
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

/**
 * Selector de unidad con búsqueda (por nombre o por grupo), agrupadas por grupo; las que no tienen grupo van al final sin encabezado.
 * No usa <select>: con 50+ opciones el popup nativo de Chrome se cierra solo en pantallas de ~768px de alto.
 */
export function UnitSelect({ id, value, onChange, groups = false, all = false }: Props) {
  const rows = useUnitRows()
  const groupNames = useGroupNames(useGroups().data)
  const options = useMemo(
    () => buildUnitGroups({ units: rows.map((r) => r.unit), groupNames, groups, all }),
    [rows, groupNames, groups, all],
  )
  return (
    <Combobox
      id={id}
      value={value}
      onChange={onChange}
      groups={options}
      placeholder={groups ? 'Elegí una unidad o un grupo…' : 'Elegí una unidad…'}
      required={!all}
    />
  )
}
