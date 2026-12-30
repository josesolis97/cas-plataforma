import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { isPending } from './cameraForm'
import { fetchUnitCamera, requestCamera, type CameraOrder } from './cameraService'

const POLL_MS = 5000

/** Cámaras que se le pueden pedir a la unidad y el pedido en curso */
export function useUnitCamera(unitId: number) {
  const qc = useQueryClient()
  const query = useQuery({
    queryKey: ['camera', unitId],
    queryFn: () => fetchUnitCamera(unitId),
    staleTime: 30_000,
    retry: false,
    refetchInterval: (q) => (isPending(q.state.data?.request) ? POLL_MS : false),
  })

  // Llegó el archivo: se recarga la galería
  const request = query.data?.request
  const finished = request?.state === 'done' ? request.sentAt : null
  useEffect(() => {
    if (finished) void qc.invalidateQueries({ queryKey: ['media', unitId] })
  }, [finished, qc, unitId])

  const send = useMutation({
    mutationFn: (order: CameraOrder) => requestCamera(unitId, order),
    onSettled: () => qc.invalidateQueries({ queryKey: ['camera', unitId] }),
  })

  return { camera: query.data, send }
}
