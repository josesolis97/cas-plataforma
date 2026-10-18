import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { api, type Group } from '@/api'
import { AssignVehiclesDialog } from '@/features/fleet/AssignVehiclesDialog'
import { planGroupAssignment } from '@/features/fleet/assignRules'
import { useGroupNames, useGroups } from '@/features/live/useCatalog'
import { useLive } from '@/stores/live'
import { afterGroupChangeInvalidations } from './groupRules'

/** Asigna vehículos a un grupo: mueve los tildados y deja "sin grupo" a los destildados que estaban en él */
export function GroupVehiclesDialog({ group, onClose }: { group: Group; onClose: () => void }) {
  const qc = useQueryClient()
  // Congelado al abrir: un vehículo que entró al grupo después no debe quedar como "destildado" y vaciarse
  const [units] = useState(() => Object.values(useLive.getState().units).sort((a, b) => a.name.localeCompare(b.name, 'es')))
  const names = useGroupNames(useGroups().data)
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
      onSettled={(ids) => {
        void qc.invalidateQueries({ queryKey: ['groups'] })
        for (const id of ids) for (const queryKey of afterGroupChangeInvalidations(id)) void qc.invalidateQueries({ queryKey: [...queryKey] })
      }}
      onClose={onClose}
    />
  )
}
