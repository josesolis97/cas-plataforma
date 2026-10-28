import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { api, type AlertRule, type GeofenceInput, type GeofenceLinkChanges, type WebAlert } from '@/api'
import { overlapOnEnable, runAlertWrite } from '@/lib/alertGate'
import { mapLimit } from '@/lib/async'

export const GEOFENCE_ALERT_RULES: AlertRule[] = [
  { key: 'geofenceEnter', type: 'geofenceEnter' },
  { key: 'geofenceExit', type: 'geofenceExit' },
]

export function useSaveGeofence() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, input }: { id: number | null; input: GeofenceInput }) =>
      id === null ? api.createGeofence(input) : api.updateGeofence(id, input),
    // The wait configs follow the geofences the user can see
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: ['geofences'] }), qc.invalidateQueries({ queryKey: ['waits'] })]),
  })
}

export function useDeleteGeofence() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: api.deleteGeofence,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['geofences'] })
      qc.invalidateQueries({ queryKey: ['geofence-links'] })
    },
  })
}

/** Geocercas asignadas directamente, por unidad y por grupo */
export interface GeofenceLinks {
  units: Map<number, Set<number>>
  groups: Map<number, Set<number>>
}

/**
 * Asignaciones de todas las unidades y grupos. Traccar no tiene una consulta inversa
 * ("unidades de esta geocerca"), así que se pregunta unidad por unidad, con varias en paralelo.
 */
export function useGeofenceLinks(unitIds: number[], groupIds: number[]) {
  const [progress, setProgress] = useState({ done: 0, total: 0 })
  const query = useQuery({
    queryKey: ['geofence-links'],
    queryFn: async (): Promise<GeofenceLinks> => {
      const tasks = [...unitIds.map((unitId) => ({ unitId })), ...groupIds.map((groupId) => ({ groupId }))]
      let done = 0
      setProgress({ done, total: tasks.length })
      const results = await mapLimit(tasks, 8, async (target) => {
        const ids = await api.getLinkedGeofenceIds(target)
        setProgress({ done: ++done, total: tasks.length })
        return ids
      })
      const links: GeofenceLinks = { units: new Map(), groups: new Map() }
      tasks.forEach((t, i) => {
        if ('unitId' in t) links.units.set(t.unitId, new Set(results[i]))
        else links.groups.set(t.groupId, new Set(results[i]))
      })
      return links
    },
    staleTime: 5 * 60_000,
  })
  return { ...query, progress }
}

export function useUpdateGeofenceLinks() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (changes: GeofenceLinkChanges) => api.updateGeofenceLinks(changes),
    onSettled: () => qc.invalidateQueries({ queryKey: ['geofence-links'] }),
  })
}

export const useGeofenceAlerts = () =>
  useQuery({ queryKey: ['web-alerts', 'geofence'], queryFn: () => api.getWebAlerts(GEOFENCE_ALERT_RULES) })

export function useSetGeofenceAlerts() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      changes,
      alerts,
      confirmed = false,
    }: {
      changes: { key: string; enabled: boolean }[]
      alerts: WebAlert[]
      confirmed?: boolean
    }): Promise<'done' | 'confirm'> => {
      const enabling = changes.filter((c) => c.enabled).map((c) => c.key)
      return runAlertWrite(
        {
          enable: enabling.length > 0,
          confirmed,
          overlap: overlapOnEnable(alerts, enabling),
          writes: changes.map((c) => ({ rule: GEOFENCE_ALERT_RULES.find((r) => r.key === c.key)!, enabled: c.enabled })),
        },
        api,
      )
    },
    // Si solo pidió confirmación no cambió nada: no hace falta releer
    onSuccess: (result) => (result === 'done' ? qc.invalidateQueries({ queryKey: ['web-alerts'] }) : undefined),
    onError: () => qc.invalidateQueries({ queryKey: ['web-alerts'] }),
  })
}
