import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { clearSensor, fetchAttributes, fetchGeofenceConfigs, fetchLiveWaits, fetchSensor, fetchWaitReport, saveGeofenceConfig, saveSensor, type GeofenceWaitInput, type SensorInput, type WaitReportQuery } from './service'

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

/** The detector looks every 30 s, so asking more often shows nothing new */
export const LIVE_POLL_MS = 30_000
/** While the last answer failed, ask again this often so the page and the indicator recover without a click */
export const LIVE_RETRY_MS = 60_000

/**
 * Live waits. The shell indicator and the Esperando page read this one cache entry.
 * A failed refresh keeps the last data (react-query), so callers decide what to show with and without it.
 */
export const useLiveWaits = () =>
  useQuery({
    queryKey: ['waits', 'live'],
    queryFn: fetchLiveWaits,
    staleTime: LIVE_POLL_MS / 2,
    refetchOnWindowFocus: true,
    refetchInterval: (q) => (q.state.status === 'error' ? LIVE_RETRY_MS : LIVE_POLL_MS),
    retry: false,
  })

/** The "Tiempos de espera" report. Open waits keep growing, so a repeated query is asked again after a short while. */
export const useWaitReport = (query: WaitReportQuery | null) =>
  useQuery({
    queryKey: ['waits', 'report', query],
    queryFn: () => fetchWaitReport(query!),
    enabled: query !== null,
    staleTime: 30_000,
    retry: false,
  })
