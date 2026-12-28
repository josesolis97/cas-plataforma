import type { Position } from '@/api'
import { IDLE_MAX_GAP_MS } from '@/lib/idle'
import { isIdling, isMoving } from '@/lib/status'

const R = 6371 // km

/** Un hueco más largo entre reportes no cuenta como movimiento (equipo sin señal o apagado) */
const MAX_GAP_MS = 10 * 60_000

export function haversineKm(a: Position, b: Position) {
  const toRad = (d: number) => (d * Math.PI) / 180
  const dLat = toRad(b.lat - a.lat)
  const dLng = toRad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}

export interface RouteSummary {
  distanceKm: number
  /** Del primer al último punto del período */
  durationMs: number
  /** Tiempo en movimiento */
  movingMs: number
  /** Tiempo detenido con el motor encendido, con el mismo hueco máximo que el reporte de ralentí */
  idleMs: number
  maxSpeedKmh: number
  /** Distancia sobre tiempo en movimiento */
  avgMovingSpeedKmh: number
  points: number
}

/**
 * Distancia del recorrido. Si el equipo tiene odómetro propio, se usa ese (en el primer y el último punto).
 * Si no, se suman los tramos con movimiento, sin posiciones inválidas ni el "baile" del GPS estando parado:
 * el acumulado de Traccar ("gps") suma también ese baile, y mezclar las dos fuentes da cualquier cosa.
 */
function routeDistanceKm(positions: Position[]) {
  const withOdometer = positions.filter((p) => p.odometerSource === 'device')
  const first = withOdometer[0]
  const last = withOdometer.at(-1)
  if (first && last && first !== last) {
    const d = last.totalDistanceKm! - first.totalDistanceKm!
    if (d >= 0) return d
  }

  let km = 0
  let prev: Position | undefined
  for (const p of positions) {
    if (!p.valid) continue
    if (prev && (isMoving(prev) || isMoving(p))) km += haversineKm(prev, p)
    prev = p
  }
  return km
}

export function summarize(positions: Position[]): RouteSummary {
  const first = positions[0]
  const last = positions.at(-1)
  if (!first || !last) {
    return { distanceKm: 0, durationMs: 0, movingMs: 0, idleMs: 0, maxSpeedKmh: 0, avgMovingSpeedKmh: 0, points: 0 }
  }

  let max = 0
  let movingMs = 0
  let idleMs = 0
  for (let i = 0; i < positions.length; i++) {
    const p = positions[i]
    if (p.valid) max = Math.max(max, p.speedKmh)
    if (i === 0) continue
    const prev = positions[i - 1]
    const gap = Date.parse(p.time) - Date.parse(prev.time)
    if (gap > 0 && gap <= MAX_GAP_MS && isMoving(prev)) movingMs += gap
    if (gap > 0 && gap <= IDLE_MAX_GAP_MS && isIdling(prev)) idleMs += gap
  }

  const distanceKm = routeDistanceKm(positions)
  return {
    distanceKm,
    durationMs: Date.parse(last.time) - Date.parse(first.time),
    movingMs,
    idleMs,
    maxSpeedKmh: max,
    avgMovingSpeedKmh: movingMs > 0 ? distanceKm / (movingMs / 3_600_000) : 0,
    points: positions.length,
  }
}
