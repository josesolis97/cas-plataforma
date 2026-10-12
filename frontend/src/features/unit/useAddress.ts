import { useQuery } from '@tanstack/react-query'
import { api, type Position } from '@/api'

// Como mucho 2 geocodificaciones a la vez: el navegador abre pocas conexiones por servidor
// y una lista llena de pedidos de dirección demoraría todo lo demás (posiciones, reportes…)
const MAX_CONCURRENT = 2
let running = 0
const waiting: (() => void)[] = []

async function limited<T>(task: () => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT) await new Promise<void>((resolve) => waiting.push(resolve))
  running++
  try {
    return await task()
  } finally {
    running--
    waiting.shift()?.()
  }
}

/**
 * Dirección de una posición. Usa la que manda Traccar y, si no vino (geocodificación a pedido),
 * la pide al Nominatim propio (/nominatim/reverse). Cachea por coordenada redondeada a `precision` decimales
 * (4 ≈ 11 m; la lista usa 3 ≈ 110 m para no pedir otra dirección cada pocos metros).
 */
export function useAddress(position: Position | undefined, { enabled = true, precision = 4 } = {}) {
  const known = position?.address ?? null
  const unitId = position?.unitId ?? null
  const lat = position?.lat.toFixed(precision)
  const lng = position?.lng.toFixed(precision)

  const query = useQuery({
    queryKey: ['geocode', unitId, precision, lat, lng],
    queryFn: () => limited(() => api.geocode(position!.lat, position!.lng)),
    enabled: enabled && !!position && !known,
    staleTime: Infinity,
    gcTime: 30 * 60_000,
    retry: 1,
    // Mientras llega la dirección nueva de la misma unidad, se mantiene la anterior (sin parpadeo)
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[1] === unitId ? prev : undefined),
  })

  return {
    address: known ?? query.data ?? null,
    loading: !known && query.isFetching && !query.data,
    error: !known && query.isError,
    retry: () => query.refetch(),
  }
}
