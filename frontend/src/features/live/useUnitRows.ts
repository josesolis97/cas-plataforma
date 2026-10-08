import { useMemo } from 'react'
import type { Position, Unit } from '@/api'
import { unitState, type UnitState } from '@/lib/status'
import { useLive } from '@/stores/live'
import { useNow } from './useLiveConnection'

export interface UnitRow {
  unit: Unit
  position: Position | undefined
  state: UnitState
}

/** Unidades con su última posición y estado calculado, ordenadas por nombre */
export function useUnitRows(): UnitRow[] {
  const units = useLive((s) => s.units)
  const positions = useLive((s) => s.positions)
  const now = useNow()

  return useMemo(
    () =>
      Object.values(units)
        .filter((u) => !u.disabled)
        .map((unit) => {
          const position = positions[unit.id]
          return { unit, position, state: unitState(unit, position, now) }
        })
        .sort((a, b) => a.unit.name.localeCompare(b.unit.name, 'es', { numeric: true })),
    [units, positions, now],
  )
}
