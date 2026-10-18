import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '@/api'
import { mapLimit } from '@/lib/async'

/** Lecturas simultáneas de conductores por vehículo */
const READ_LIMIT = 4

export type LinkedState = { status: 'ok'; ids: number[] } | { status: 'error' }

/**
 * Conductores vinculados a cada vehículo visible, leídos perezosamente con un GET /api/drivers?deviceId= por
 * vehículo (hay que usar ese endpoint: no existe uno que liste los vínculos de todos de una vez) y a lo sumo
 * READ_LIMIT a la vez. Solo se piden los que están en `unitIds` y todavía no se leyeron.
 */
export function useUnitDrivers(unitIds: number[]) {
  const qc = useQueryClient()
  const [linked, setLinked] = useState(new Map<number, LinkedState>())
  const requested = useRef(new Set<number>())

  const read = useCallback(
    async (ids: number[]) => {
      await mapLimit(ids, READ_LIMIT, async (id) => {
        let state: LinkedState
        try {
          state = { status: 'ok', ids: await api.getUnitDriverIds(id) }
        } catch {
          state = { status: 'error' }
        }
        setLinked((m) => new Map(m).set(id, state))
      })
    },
    [],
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

  return { linked, reload }
}
