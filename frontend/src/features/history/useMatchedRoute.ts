import { useEffect, useRef, useState } from 'react'
import type { Position } from '@/api'
import { fetchOsrmMatch } from '@/api/traccar/osrm'
import { CONCURRENCY, createChunkCache, matchRoute, type MatchedRoute, type MatchOutcome } from '@/lib/matchRoute'

// Respuestas por pedido (no por recorrido): alternar el interruptor, volver a la página o reintentar tras un fallo
// solo vuelve a pedir los trozos que faltan
const chunkCache = createChunkCache()

export type MatchStatus = 'idle' | 'loading' | 'done' | 'partial' | 'failed'

export interface MatchedRouteState {
  /** null mientras carga, si está desactivado o si no se pudo ajustar: el mapa dibuja el recorrido original */
  data: MatchedRoute | null
  status: MatchStatus
  progress: { done: number; total: number }
  /** Trozos sin ajustar y total, para avisar cuando el ajuste es parcial */
  failed: number
  total: number
}

/** Ajusta el recorrido a las calles en segundo plano, con a lo sumo CONCURRENCY pedidos a la vez */
export function useMatchedRoute(positions: Position[], enabled: boolean): MatchedRouteState {
  const [result, setResult] = useState<{ for: Position[]; outcome: MatchOutcome } | null>(null)
  const [progress, setProgress] = useState<{ for: Position[]; done: number; total: number } | null>(null)
  const latest = useRef(result)
  useEffect(() => {
    latest.current = result
  })
  const active = enabled && positions.length > 1

  useEffect(() => {
    if (!active) return
    const prev = latest.current
    // Ya ajustado por completo: nada que pedir
    if (prev?.for === positions && prev.outcome.failed === 0) return
    const ctrl = new AbortController()
    matchRoute(positions, fetchOsrmMatch, {
      concurrency: CONCURRENCY,
      cache: chunkCache,
      signal: ctrl.signal,
      onProgress: (done, total) => setProgress({ for: positions, done, total }),
    })
      .then((outcome) => setResult({ for: positions, outcome }))
      .catch(() => {
        // Cancelado (otro recorrido o se apagó el interruptor): no es un error. Cualquier otra falla deja el recorrido original
        if (!ctrl.signal.aborted) setResult({ for: positions, outcome: { geometry: null, total: 1, failed: 1 } })
      })
    return () => ctrl.abort()
  }, [active, positions])

  const outcome = active && result?.for === positions ? result.outcome : null
  const mine = progress?.for === positions ? progress : null
  const matchedSome = !!outcome && outcome.total > 0 && outcome.failed < outcome.total
  const status: MatchStatus = !active
    ? 'idle'
    : !outcome
      ? 'loading'
      : matchedSome
        ? outcome.failed > 0
          ? 'partial'
          : 'done'
        : outcome.total > 0
          ? 'failed'
          : 'idle'
  return {
    data: matchedSome ? outcome.geometry : null,
    status,
    progress: { done: mine?.done ?? 0, total: mine?.total ?? 0 },
    failed: outcome?.failed ?? 0,
    total: outcome?.total ?? 0,
  }
}
