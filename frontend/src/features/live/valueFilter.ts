import { useMemo } from 'react'
import { usePersistentState } from '@/lib/usePersistentState'
import type { UnitRow } from './useUnitRows'

/** "all" = todas las unidades, "none" = las que no tienen el dato, texto = el valor elegido */
export type ValueFilter = 'all' | 'none' | string

/** Filtro de unidades por un dato de texto (tipo de GPS, modelo…) */
export interface ValueFilterState {
  /** Valores presentes en la flota, con cuántas unidades tiene cada uno */
  counts: Map<string, number>
  value: ValueFilter
  onChange: (value: ValueFilter) => void
}

export const matchesFilter = (filter: ValueFilter, value: string | null) =>
  filter === 'all' || value === (filter === 'none' ? null : filter)

/**
 * Filtro recordado en el navegador. `get` tiene que ser estable (definida fuera del componente).
 * Si el valor guardado ya no está en la flota, vuelve a "todos".
 */
export function useValueFilter(key: string, rows: UnitRow[], get: (row: UnitRow) => string | null): ValueFilterState {
  const [value, setValue] = usePersistentState<ValueFilter>(key, 'all')

  const counts = useMemo(() => {
    const c = new Map<string, number>()
    for (const r of rows) {
      const v = get(r)
      if (v) c.set(v, (c.get(v) ?? 0) + 1)
    }
    return c
  }, [rows, get])

  const stale = value !== 'all' && value !== 'none' && rows.length > 0 && !counts.has(value)
  return { counts, value: stale ? 'all' : value, onChange: setValue }
}
