import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { isRetryableError } from './errors'
import { detailRefetchInterval, listRefetchInterval } from './progress'
import {
  addRemito, addStop, closeTrip, deleteRemito, deleteRemitoFile, deleteTrip, getTrip, listDeviceTrips, listGeofences, listTrips, openTrip, patchRemito,
  patchTrip, removeStop, reorderStops, uploadRemitoFile, type OpenTripInput, type RemitoInput, type RemitoPatch, type TripsQuery,
} from './service'

/** Every key starts with "trips": one invalidation refreshes the list, the detail and the device history together */
export const tripKeys = {
  all: ['trips'] as const,
  list: (q: TripsQuery) => ['trips', 'list', q] as const,
  device: (deviceId: number) => ['trips', 'device', deviceId] as const,
  detail: (id: number) => ['trips', 'detail', id] as const,
  geofences: () => ['trips', 'geofences'] as const,
}

export const invalidateTrips = (qc: QueryClient) => qc.invalidateQueries({ queryKey: tripKeys.all })

// No automatic retries: a missing service shows its message once, and retryable refusals are the user's call.
// The only polling is the 60 s refetch of OPEN trips (stop progress is written by the worker); closed trips never poll.

export const tripsOptions = (q: TripsQuery, enabled = true) => ({
  queryKey: tripKeys.list(q),
  queryFn: () => listTrips(q),
  enabled,
  staleTime: 30_000,
  retry: false as const,
  refetchInterval: (query: { state: { data: Awaited<ReturnType<typeof listTrips>> | undefined } }) => listRefetchInterval(query.state.data),
})

export const tripOptions = (id: number, enabled = true) => ({
  queryKey: tripKeys.detail(id),
  queryFn: () => getTrip(id),
  enabled,
  staleTime: 15_000,
  retry: false as const,
  refetchInterval: (query: { state: { data: Awaited<ReturnType<typeof getTrip>> | undefined } }) => detailRefetchInterval(query.state.data),
})

export const useTrips = (q: TripsQuery, enabled = true) => useQuery(tripsOptions(q, enabled))

export const useDeviceTrips = (deviceId: number, enabled = true) =>
  useQuery({ queryKey: tripKeys.device(deviceId), queryFn: () => listDeviceTrips(deviceId), enabled, staleTime: 30_000, retry: false })

export const useTrip = (id: number, enabled = true) => useQuery(tripOptions(id, enabled))

/** Geofences change rarely and come from Traccar through the service: keep them while a planner is open */
export const useGeofences = (enabled = true) =>
  useQuery({ queryKey: tripKeys.geofences(), queryFn: listGeofences, enabled, staleTime: 5 * 60_000, retry: false })

function useInvalidate() {
  const qc = useQueryClient()
  return () => invalidateTrips(qc)
}

// Every mutation refreshes on settle, success or not: a 404 or 409 means what is on screen is out of date

export function useOpenTrip(deviceId: number) {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: (input: OpenTripInput) => openTrip(deviceId, input), onSettled: () => void invalidate() })
}

export function usePatchTrip(id: number) {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: (notes: string | null) => patchTrip(id, { notes }), onSettled: () => void invalidate() })
}

export function useDeleteTrip() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: deleteTrip, onSettled: () => void invalidate() })
}

/** A close that fails with a retryable refusal is NOT repeated silently: `closeFailure(error)` tells the UI to offer "Reintentar" */
export const CLOSE_MUTATION_OPTIONS = { retry: false } as const

export function useCloseTrip(id: number) {
  const invalidate = useInvalidate()
  return useMutation({ ...CLOSE_MUTATION_OPTIONS, mutationFn: (endedAt?: string) => closeTrip(id, endedAt), onSettled: () => void invalidate() })
}

/** What the UI shows after a failed close, and whether it can offer to try again; null when there was no failure */
export function closeFailure(error: unknown): { retryable: boolean; message: string } | null {
  if (error === null || error === undefined) return null
  return { retryable: isRetryableError(error), message: error instanceof Error ? error.message : 'No se pudo cerrar el viaje.' }
}

export function useAddStop(tripId: number) {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: (geofenceId: number) => addStop(tripId, geofenceId), onSettled: () => void invalidate() })
}

export function useRemoveStop(tripId: number) {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: (stopId: number) => removeStop(tripId, stopId), onSettled: () => void invalidate() })
}

export function useReorderStops(tripId: number) {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: (stopIds: number[]) => reorderStops(tripId, stopIds), onSettled: () => void invalidate() })
}

export function useAddRemito(tripId: number) {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: (input: RemitoInput) => addRemito(tripId, input), onSettled: () => void invalidate() })
}

export function usePatchRemito() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: (v: { id: number; patch: RemitoPatch }) => patchRemito(v.id, v.patch), onSettled: () => void invalidate() })
}

export function useDeleteRemito() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: deleteRemito, onSettled: () => void invalidate() })
}

export function useUploadRemitoFile() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: (v: { remitoId: number; file: File }) => uploadRemitoFile(v.remitoId, v.file), onSettled: () => void invalidate() })
}

export function useDeleteRemitoFile() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: (v: { remitoId: number; fileId: string }) => deleteRemitoFile(v.remitoId, v.fileId), onSettled: () => void invalidate() })
}
