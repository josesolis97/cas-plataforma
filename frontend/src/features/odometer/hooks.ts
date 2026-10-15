import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { tripsRange, TRIPS_DAYS } from './partial'
import { deleteTrip, fetchDaily, fetchMeter, fetchTrips, resetMeter, updateTripNote } from './service'

/** The service caches the live reading for 30 s, so polling faster would not show anything new */
const METER_REFRESH_MS = 30_000

export const useMeter = (deviceId: number) =>
  useQuery({
    queryKey: ['odometer', 'meter', deviceId],
    queryFn: () => fetchMeter(deviceId),
    staleTime: METER_REFRESH_MS,
    // No polling while the last attempt failed (e.g. service not deployed)
    refetchInterval: (q) => (q.state.status === 'error' ? false : METER_REFRESH_MS),
    retry: false,
  })

export const useTrips = (deviceId: number, enabled: boolean) =>
  useQuery({
    // The key carries the day so a panel left open overnight moves its window
    queryKey: ['odometer', 'trips', deviceId, tripsRange(TRIPS_DAYS).to],
    queryFn: () => {
      const { from, to } = tripsRange(TRIPS_DAYS)
      return fetchTrips([deviceId], from, to)
    },
    staleTime: 60_000,
    retry: false,
    enabled,
  })

export interface KmQuery {
  /** Device id, or "all" for the fleet */
  target: string
  from: string
  to: string
}

const ids = (q: KmQuery) => (q.target === 'all' ? 'all' : [Number(q.target)])

export const useDailyReport = (q: KmQuery | null) =>
  useQuery({
    queryKey: ['odometer', 'daily', q],
    queryFn: () => fetchDaily(ids(q!), q!.from, q!.to),
    staleTime: 60_000,
    retry: false,
    enabled: !!q,
  })

export const useReportTrips = (q: KmQuery | null) =>
  useQuery({
    queryKey: ['odometer', 'report-trips', q],
    queryFn: () => fetchTrips(ids(q!), q!.from, q!.to),
    staleTime: 60_000,
    retry: false,
    enabled: !!q,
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
    onSettled: () => void invalidate(),
  })
}

export function useDeleteTrip() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: deleteTrip, onSettled: () => void invalidate() })
}
