import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { fetchGeofenceConfigs, saveGeofenceConfig, type GeofenceWaitInput } from './service'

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
