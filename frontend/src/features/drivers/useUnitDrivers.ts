import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '@/api'
import { mapLimit } from '@/lib/async'

/** Lecturas simultáneas de conductores por vehículo */
const READ_LIMIT = 4

/** Una lectura reciente se reusa del caché en vez de repetir el GET */
const STALE_MS = 60_000

export type LinkedState = { status: 'ok'; ids: number[] } | { status: 'error' }

/**
 * Conductores vinculados a cada vehículo visible. Se lee un `GET /api/drivers?deviceId=` por vehículo (no existe un
 * endpoint que liste los vínculos de todos de una vez), a lo sumo READ_LIMIT a la vez, a través de React Query para
 * reusar el caché de la pantalla y sus invalidaciones. Se piden todos los de `unitIds` que todavía no se leyeron.
 */
export function useUnitDrivers(unitIds: number[]) {
  const qc = useQueryClient()
  const [linked, setLinked] = useState(new Map<number, LinkedState>())
  const requested = useRef(new Set<number>())
  // Al cerrar el diálogo las lecturas en vuelo no deben actualizar estado
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const read = useCallback(
    async (ids: number[]) => {
      await mapLimit(ids, READ_LIMIT, async (id) => {
        if (!alive.current) return
        let state: LinkedState
        try {
          const found = await qc.fetchQuery({ queryKey: ['unit-drivers', id], queryFn: () => api.getUnitDriverIds(id), staleTime: STALE_MS })
          state = { status: 'ok', ids: found }
        } catch {
          state = { status: 'error' }
        }
        if (alive.current) setLinked((m) => new Map(m).set(id, state))
      })
    },
    [qc],
  )

  const key = unitIds.join(',')
  useEffect(() => {
    const missing = unitIds.filter((id) => !requested.current.has(id))
    for (const id of missing) requested.current.add(id)
    if (missing.length) void read(missing)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` resume `unitIds`
  }, [key, read])

  /** Vuelve a leer vehículos y deja frescos los cachés de la pantalla de conductores */
  const reload = useCallback(
    async (ids: number[]) => {
      void qc.invalidateQueries({ queryKey: ['drivers'] })
      for (const id of ids) void qc.invalidateQueries({ queryKey: ['unit-drivers', id] })
      await read(ids)
    },
    [qc, read],
  )

  /** Vuelve a leer solo los vehículos cuya lectura falló */
  const retryFailed = useCallback(() => read([...linked].filter(([, l]) => l.status === 'error').map(([id]) => id)), [linked, read])

  return { linked, reload, retryFailed }
}
