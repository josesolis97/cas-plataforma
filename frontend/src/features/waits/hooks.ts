import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { clearSensor, fetchAttributes, fetchGeofenceConfigs, fetchSensor, saveGeofenceConfig, saveSensor, type GeofenceWaitInput, type SensorInput } from './service'

/** Wait configs of the geofences the user can see. The editor reads it; a missing service shows its message once. */
export const useGeofenceWaitConfigs = () =>
  useQuery({
    queryKey: ['waits', 'geofences'],
    queryFn: fetchGeofenceConfigs,
    staleTime: 60_000,
    // No polling and no retries: the editor keeps working without it
    retry: false,
  })

export function useSaveGeofenceWait() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { geofenceId: number; input: GeofenceWaitInput }) => saveGeofenceConfig(v.geofenceId, v.input),
    // Refresh on settle, success or not: a 404 or 400 means what is on screen is out of date
    onSettled: () => void qc.invalidateQueries({ queryKey: ['waits'] }),
  })
}

/** Sensor of one unit. Only the admin section asks for it, and only once expanded */
export const useUnitSensor = (deviceId: number) =>
  useQuery({ queryKey: ['waits', 'sensor', deviceId], queryFn: () => fetchSensor(deviceId), staleTime: 60_000, retry: false })

/** What the unit reports right now; read when the section opens, so it is never stale */
export const useReportedAttributes = (deviceId: number) =>
  useQuery({ queryKey: ['waits', 'attributes', deviceId], queryFn: () => fetchAttributes(deviceId), staleTime: 0, gcTime: 0, retry: false })

export function useSaveSensor(deviceId: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: SensorInput) => saveSensor(deviceId, input),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['waits', 'sensor', deviceId] }),
  })
}

export function useClearSensor(deviceId: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => clearSensor(deviceId),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['waits', 'sensor', deviceId] }),
  })
}
