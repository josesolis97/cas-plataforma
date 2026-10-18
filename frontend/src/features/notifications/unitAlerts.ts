import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type Unit } from '@/api'
import { groupAncestry } from '@/api/traccar/groupAncestry'
import { unitAlertsEnabled, unitAlertsKey } from './unitAlertsLogic'

/** Alerts of one vehicle; loads only while the section is open and the group chain is known */
export function useUnitAlerts(unit: Unit, open: boolean) {
  // Same key as the shared group catalog, so it reuses its cache
  const groups = useQuery({ queryKey: ['groups'], queryFn: api.getGroups, enabled: open })
  const ancestors = groupAncestry(unit.groupId, groups.data ?? [])
  const key = unitAlertsKey(unit.id, ancestors)
  const alerts = useQuery({
    queryKey: key,
    queryFn: () => api.getUnitAlerts(unit.id, ancestors),
    enabled: unitAlertsEnabled(open, groups.isSuccess),
  })
  return { groups, alerts, key }
}

/** Link or unlink one alert; refetches the exact key on success and on error (a stale tab or a 400 leaves it out of date) */
export function useSetUnitAlert(unitId: number, key: readonly unknown[]) {
  const qc = useQueryClient()
  return useMutation({
    networkMode: 'always',
    mutationFn: (v: { id: number; on: boolean }) => api.setUnitAlert(unitId, v.id, v.on),
    onSettled: () => qc.invalidateQueries({ queryKey: [...key], exact: true }),
  })
}
