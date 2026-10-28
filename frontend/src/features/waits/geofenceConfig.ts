import type { GeofenceArea, GeofenceShape } from '@/api'
import type { GeofenceWaitConfig, GeofenceWaitInput } from './service'

export const MIN_THRESHOLD = 1
export const MAX_THRESHOLD = 1440

export const SHAPE_BLOCK_TEXT = 'Las rutas y las geocercas con huecos no se pueden controlar.'
export const THRESHOLD_TEXT = 'El máximo debe ser un número entero entre 1 y 1440 minutos.'

export type ThresholdResult = { ok: true; value: number } | { ok: false; message: string }

/** Plain decimal digits only: "1.5", "1e2" or "30min" are refused. */
export function parseThreshold(text: string): ThresholdResult {
  const t = text.trim()
  if (!/^[0-9]{1,4}$/.test(t)) return { ok: false, message: THRESHOLD_TEXT }
  const value = Number(t)
  return value >= MIN_THRESHOLD && value <= MAX_THRESHOLD ? { ok: true, value } : { ok: false, message: THRESHOLD_TEXT }
}

/**
 * Why a geofence cannot be controlled, or null when it can. Only circles and single-ring polygons are tested
 * for containment (what the service accepts); the service answers `unsupported_shape` for the rest.
 */
export function shapeBlock(shape: GeofenceShape, area: GeofenceArea | null): string | null {
  if (shape === 'line') return SHAPE_BLOCK_TEXT
  if (area?.shape === 'line') return SHAPE_BLOCK_TEXT
  if (area?.shape === 'polygon' && area.rings.length > 1) return SHAPE_BLOCK_TEXT
  return null
}

export type SaveStep = { kind: 'skip' } | { kind: 'put'; input: GeofenceWaitInput } | { kind: 'invalid'; message: string }

/**
 * What to tell the wait service once the Traccar geofence is saved.
 * - Unknown stored state (still loading, or the service is down) or an uncontrollable shape: leave it alone.
 * - Toggle off and it was already off: nothing to do. Off and it was on: switch it off (no threshold needed).
 * - Toggle on: always send it, so a threshold edit or a changed geometry is re-validated by the service.
 */
export function saveStep(v: {
  known: boolean
  stored: Pick<GeofenceWaitConfig, 'controlled' | 'thresholdMin'>
  controlled: boolean
  threshold: string
  blocked: boolean
}): SaveStep {
  if (!v.known || v.blocked) return { kind: 'skip' }
  if (!v.controlled) return v.stored.controlled ? { kind: 'put', input: { controlled: false } } : { kind: 'skip' }
  const t = parseThreshold(v.threshold)
  return t.ok ? { kind: 'put', input: { controlled: true, thresholdMin: t.value } } : { kind: 'invalid', message: t.message }
}
