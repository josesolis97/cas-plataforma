import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { tripsRange, TRIPS_DAYS } from './partial'
import { deleteTrip, fetchMeter, fetchTrips, resetMeter, updateTripNote } from './service'

/** The service caches the live reading for 30 s, so polling faster would not show anything new */
const METER_REFRESH_MS = 30_000

export const useMeter = (deviceId: number) =>
  useQuery({
    queryKey: ['odometer', 'meter', deviceId],
    queryFn: () => fetchMeter(deviceId),
    staleTime: METER_REFRESH_MS,
    refetchInterval: METER_REFRESH_MS,
    retry: false,
  })

export const useTrips = (deviceId: number) =>
  useQuery({
    // The key carries the day so a panel left open overnight moves its window
    queryKey: ['odometer', 'trips', deviceId, tripsRange(TRIPS_DAYS).to],
    queryFn: () => {
      const { from, to } = tripsRange(TRIPS_DAYS)
      return fetchTrips([deviceId], from, to)
    },
    staleTime: 60_000,
    retry: false,
  })

function useInvalidate() {
  const qc = useQueryClient()
  return () => qc.invalidateQueries({ queryKey: ['odometer'] })
}

export function useResetMeter(deviceId: number) {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: (v: { expectedBaselineAt: string; note: string }) => resetMeter(deviceId, v.expectedBaselineAt, v.note),
    // Also on error: a stale_meter means the meter on screen is out of date
    onSettled: () => void invalidate(),
  })
}

export function useUpdateTripNote() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: (v: { id: number; note: string | null }) => updateTripNote(v.id, v.note),
    onSuccess: () => void invalidate(),
  })
}

export function useDeleteTrip() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: deleteTrip, onSettled: () => void invalidate() })
}
