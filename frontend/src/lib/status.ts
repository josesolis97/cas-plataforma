import type { Position, Unit } from '@/api'

export type UnitState = 'moving' | 'idle' | 'stopped' | 'offline'

/** Sin reporte por más de este tiempo, la unidad se considera "sin reporte" aunque Traccar no la haya marcado offline */
const STALE_MS = 30 * 60_000
/** Por debajo de esta velocidad la unidad cuenta como quieta; el mismo umbral que usa el reporte de cas-odometer */
export const MOVING_KMH = 3

/**
 * Ralentí: contacto puesto y casi sin velocidad. No mira `motion`, que en los Teltonika sale del acelerómetro y
 * queda en true mientras el motor vibra.
 */
export const isIdling = (p: Pick<Position, 'ignition' | 'speedKmh'>) => p.ignition === true && p.speedKmh < MOVING_KMH

/** En movimiento: lo que informa el equipo (o la velocidad, si no informa `motion`), salvo que esté en ralentí */
export const isMoving = (p: Pick<Position, 'ignition' | 'speedKmh' | 'motion'>) => !isIdling(p) && (p.motion ?? p.speedKmh > MOVING_KMH)

export function unitState(unit: Unit, position: Position | undefined, now = Date.now()): UnitState {
  const last = unit.lastUpdate ? Date.parse(unit.lastUpdate) : 0
  if (!position || (unit.status !== 'online' && now - last > STALE_MS)) return 'offline'
  if (isIdling(position)) return 'idle'
  if (isMoving(position)) return 'moving'
  return position.ignition ? 'idle' : 'stopped'
}

export const STATE_META: Record<UnitState, { label: string; short: string; color: string }> = {
  moving: { label: 'En movimiento', short: 'Movimiento', color: '#22c55e' },
  idle: { label: 'Detenido encendido', short: 'Ralentí', color: '#f59e0b' },
  stopped: { label: 'Detenido', short: 'Detenido', color: '#3b82f6' },
  offline: { label: 'Sin reporte', short: 'Sin reporte', color: '#64748b' },
}

export const STATE_ORDER: UnitState[] = ['moving', 'idle', 'stopped', 'offline']
