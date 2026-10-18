import { useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { api, type Group } from '@/api'
import { AssignVehiclesDialog } from '@/features/fleet/AssignVehiclesDialog'
import { planGroupAssignment } from '@/features/fleet/assignRules'
import { useGroupNames, useGroups } from '@/features/live/useCatalog'
import { useLive } from '@/stores/live'
import { afterGroupChangeInvalidations } from './groupRules'

/** Asigna vehículos a un grupo: mueve los tildados y deja "sin grupo" a los destildados que estaban en él */
export function GroupVehiclesDialog({ group, onClose }: { group: Group; onClose: () => void }) {
  const qc = useQueryClient()
  const unitsById = useLive((s) => s.units)
  const units = useMemo(() => Object.values(unitsById).sort((a, b) => a.name.localeCompare(b.name, 'es')), [unitsById])
  const names = useGroupNames(useGroups().data)
  // Congelado al abrir: el estado en vivo cambia mientras se guarda y no debe mover las marcas
  const [initial] = useState(() => new Set(units.filter((u) => u.groupId === group.id).map((u) => u.id)))
  const nameOf = (id: number) => names.get(id) ?? 'otro grupo'

  return (
    <AssignVehiclesDialog
      title={`Vehículos de ${names.get(group.id) ?? group.name}`}
      units={units}
      initial={initial}
      hint={(u) => (u.groupId === null ? 'sin grupo' : `en ${nameOf(u.groupId)}`)}
      warning={(u) => (u.groupId === null ? null : `se mueve desde ${nameOf(u.groupId)}`)}
      plan={(selected) => {
        const { move, clear } = planGroupAssignment(units, group.id, selected)
        const set = (unitId: number, groupId: number | null) => ({ unitId, run: async () => useLive.getState().apply({ units: [await api.setUnitGroup(unitId, groupId)] }) })
        return [...move.map((m) => set(m.unitId, group.id)), ...clear.map((id) => set(id, null))]
      }}
      onWritten={(ids) => {
        void qc.invalidateQueries({ queryKey: ['groups'] })
        for (const id of ids) for (const queryKey of afterGroupChangeInvalidations(id)) void qc.invalidateQueries({ queryKey: [...queryKey] })
      }}
      onClose={onClose}
    />
  )
}
