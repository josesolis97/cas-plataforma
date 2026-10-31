import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { api, isUnreachable } from '@/api'
import { RETRY_UNREACHABLE_MS } from '@/features/auth/hooks'
import { useLive } from '@/stores/live'
import { createReopenRefresher, refreshLive } from './liveRefresh'

const UNITS_REFRESH_MS = 60_000

/** Carga unidades y últimas posiciones, y después mantiene el store al día por WebSocket. */
export function useLiveConnection() {
  const qc = useQueryClient()
  const initial = useQuery({
    queryKey: ['live-initial'],
    queryFn: async () => {
      const [units, positions] = await Promise.all([api.getUnits(), api.getLatestPositions()])
      useLive.getState().setInitial(units, positions)
      return true
    },
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    // Servidor caído al entrar: se vuelve a probar solo
    refetchInterval: (q) => (isUnreachable(q.state.error) ? RETRY_UNREACHABLE_MS : false),
  })

  const loaded = initial.isSuccess
  useEffect(() => {
    if (!loaded) return
    const { apply, setSocket } = useLive.getState()
    const refreshOnReopen = createReopenRefresher(() => void refreshLive(api))
    return api.connectLive({
      onUpdate: (update) => {
        apply(update)
        // Llegó una foto o un video: se recarga la galería de esa unidad
        const withMedia = new Set([
          ...(update.positions ?? []).filter((p) => p.media.length > 0).map((p) => p.unitId),
          ...(update.events ?? []).filter((e) => e.media).map((e) => e.unitId),
        ])
        withMedia.forEach((id) => qc.invalidateQueries({ queryKey: ['media', id] }))
      },
      onStatus: (status) => {
        setSocket(status)
        refreshOnReopen(status)
        // Si el socket se cae puede ser porque venció la sesión: la verificamos
        if (status === 'closed') qc.invalidateQueries({ queryKey: ['session'] })
      },
    })
  }, [loaded, qc])

  // Traccar no avisa por el WebSocket cuando se editan los atributos de un equipo (nombres y colores de
  // sensores…): se vuelven a pedir las unidades cada tanto y al volver a la pestaña, para ver los cambios
  // que haga otro usuario sin recargar. Junto con las unidades se piden las últimas posiciones: si el socket
  // quedó mudo (segundo plano, suspensión, un proxy que lo corta) esto corrige los datos viejos.
  useEffect(() => {
    if (!loaded) return
    const refresh = () => {
      if (document.visibilityState !== 'visible') return
      void refreshLive(api)
    }
    const timer = setInterval(refresh, UNITS_REFRESH_MS)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [loaded])

  return initial
}

/** Fuerza un re-render periódico para que el estado "sin reporte" se actualice solo */
export function useNow(intervalMs = 30_000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(t)
  }, [intervalMs, setNow])
  return now
}
