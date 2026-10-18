import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type Unit } from '@/api'
import { groupAncestry } from '@/api/traccar/groupAncestry'
import { useGroups } from '@/features/live/useCatalog'
import { unitAlertsEnabled, unitAlertsKey } from './unitAlertsLogic'

/** Alertas de un vehículo; cargan solo con la sección abierta y la cadena de grupos conocida */
export function useUnitAlerts(unit: Unit, open: boolean) {
  const groups = useGroups(open)
  const ancestors = groupAncestry(unit.groupId, groups.data ?? [])
  const key = unitAlertsKey(unit.id, ancestors)
  const alerts = useQuery({
    queryKey: key,
    queryFn: () => api.getUnitAlerts(unit.id, ancestors),
    enabled: unitAlertsEnabled(open, groups.isSuccess),
  })
  return { groups, alerts, key }
}

/** Vincula o desvincula una alerta; refresca la clave exacta al terminar, con éxito o error (una pestaña vieja o un 400 dejan el dato desactualizado) */
export function useSetUnitAlert(unitId: number, key: readonly unknown[]) {
  const qc = useQueryClient()
  return useMutation({
    networkMode: 'always',
    mutationFn: (v: { id: number; on: boolean }) => api.setUnitAlert(unitId, v.id, v.on),
    onSettled: () => qc.invalidateQueries({ queryKey: [...key], exact: true }),
  })
}
