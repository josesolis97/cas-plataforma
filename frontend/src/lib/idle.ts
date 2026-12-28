import type { Group, Position } from '@/api'
import { isIdling } from './status'

/**
 * Minutos del control de ralentí que aplican a una unidad: los de su grupo o, si no tiene, los del grupo
 * ancestro más cercano que lo tenga activado. undefined si ninguno lo tiene (o sin grupo).
 */
export function idleMinutesFor(groupId: number | null | undefined, groups: Group[] | undefined): number | undefined {
  if (!groupId || !groups) return undefined
  const byId = new Map(groups.map((g) => [g.id, g]))
  const seen = new Set<number>()
  for (let g = byId.get(groupId); g && !seen.has(g.id); g = g.parentId === null ? undefined : byId.get(g.parentId)) {
    seen.add(g.id)
    if (g.idleMinutes !== undefined) return g.idleMinutes
  }
  return undefined
}

/** Un hueco mayor entre posiciones corta el ralentí: no se cuenta tiempo sin datos (igual que en cas-odometer) */
export const IDLE_MAX_GAP_MS = 5 * 60_000

export interface CurrentIdle {
  startMs: number
  /** El ralentí llega hasta la primera posición recibida: pudo haber empezado antes */
  open: boolean
}

/** Ralentí en curso según la última posición, o null si esa posición ya no es ralentí. Acepta posiciones desordenadas */
export function currentIdle(positions: Pick<Position, 'time' | 'ignition' | 'speedKmh'>[]): CurrentIdle | null {
  const sorted = positions
    .map((p) => ({ t: Date.parse(p.time), idle: isIdling(p) }))
    .filter((p) => Number.isFinite(p.t))
    .sort((a, b) => a.t - b.t)
  let start: number | null = null
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i]
    if (!p.idle || (start !== null && start - p.t > IDLE_MAX_GAP_MS)) return start === null ? null : { startMs: start, open: false }
    start = p.t
  }
  return start === null ? null : { startMs: start, open: true }
}

/** Horas hacia atrás que se consultan, de menos a más: casi siempre alcanza con la primera */
const LOOKBACK_HOURS = [1, 6, 24]

/** Busca cuándo empezó el ralentí en curso, ampliando la ventana solo si la anterior es ralentí de punta a punta */
export async function findIdleStart(
  lastFixMs: number,
  load: (from: Date) => Promise<Pick<Position, 'time' | 'ignition' | 'speedKmh'>[]>,
): Promise<CurrentIdle | null> {
  let found: CurrentIdle | null = null
  for (const hours of LOOKBACK_HOURS) {
    const from = lastFixMs - hours * 3_600_000
    found = currentIdle(await load(new Date(from)))
    if (!found?.open) return found
    // La primera posición está lejos del borde de la ventana: hay un hueco sin datos, el ralentí empezó ahí
    if (found.startMs - from > IDLE_MAX_GAP_MS) return { ...found, open: false }
  }
  return found
}

export interface IdleSum {
  ms: number
  count: number
  /** Cuántos llegaron al límite del grupo */
  over: number
}

/** Tiempo total, cantidad y cuántos llegaron a `limitMinutes` */
export const sumIdle = (episodes: { durationMs: number }[], limitMinutes: number): IdleSum => ({
  ms: episodes.reduce((t, e) => t + e.durationMs, 0),
  count: episodes.length,
  over: episodes.filter((e) => e.durationMs >= limitMinutes * 60_000).length,
})
