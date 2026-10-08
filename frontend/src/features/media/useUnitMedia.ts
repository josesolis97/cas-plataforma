import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { api, type MediaFile, type Position, type Unit } from '@/api'
import { dayjs } from '@/lib/format'

const DAYS = 7

/**
 * Fotos y videos de la unidad de los últimos días, del más nuevo al más viejo.
 * Suma los que llegan en vivo con la última posición, sin esperar a la próxima consulta.
 */
export function useUnitMedia(unit: Unit, position: Position | undefined) {
  const query = useQuery({
    queryKey: ['media', unit.id],
    queryFn: () => api.getMedia(unit, dayjs().startOf('day').subtract(DAYS - 1, 'day').toDate(), new Date()),
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
  })

  const files = useMemo(() => {
    const live: MediaFile[] = (position?.media ?? []).map((m) => ({
      ...m,
      url: api.mediaUrl(unit, m.file),
      time: position!.time,
      positionId: position!.id,
    }))
    const history = query.data ?? []
    const known = new Set(history.map((m) => m.file))
    return [...live.filter((m) => !known.has(m.file)), ...history]
  }, [unit, position, query.data])

  return { files, loading: query.isPending, error: query.isError, days: DAYS }
}
