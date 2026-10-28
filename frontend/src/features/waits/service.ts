import { ApiError } from '@/api'

// Wait-time control: served by the cas-wait service (published by the app's nginx at /wait-api/).
// Like cas-docs, it validates the session against Traccar and is not part of the Traccar adapter.

export interface GeofenceWaitConfig {
  geofenceId: number
  controlled: boolean
  /** null until the geofence has been configured once */
  thresholdMin: number | null
}

export interface GeofenceWaitConfigs {
  /** The caller may change the config (session is not read-only) */
  canEdit: boolean
  items: GeofenceWaitConfig[]
}

export interface GeofenceWaitInput {
  controlled: boolean
  /** Required by the service when `controlled` is true; 1 to 1440 */
  thresholdMin?: number
}

/** Error answered by the service as `{ error: code }`; `reason` keeps that code so the UI can pick a message */
export class WaitsError extends ApiError {
  readonly reason: string
  constructor(status: number, reason: string, message: string, code: ApiError['code'] = 'server') {
    super(status, code, message)
    this.reason = reason
  }
}

const GENERIC_INVALID = 'Los datos no son válidos. Revisalos e intentá de nuevo.'
const DOWN = 'El control de tiempo de espera no responde ahora, probá de nuevo en unos minutos'

const MESSAGES: Record<string, string> = {
  invalid_threshold: 'El máximo debe ser un número entero entre 1 y 1440 minutos.',
  invalid_controlled: GENERIC_INVALID,
  invalid_body: GENERIC_INVALID,
  invalid_id: GENERIC_INVALID,
  invalid_area: 'La geocerca no tiene un área válida. Dibujala de nuevo y guardá.',
  unsupported_shape: 'Las rutas y las geocercas con huecos no se pueden controlar.',
  readonly: 'Tu usuario es de solo lectura.',
  not_found: 'La geocerca ya no existe o no tenés acceso a ella.',
  forbidden_origin: 'La solicitud fue rechazada. Recargá la página e intentá de nuevo.',
  traccar_unavailable: 'No se pudo verificar tu acceso a la geocerca. Probá de nuevo en unos minutos.',
}

const unavailable = () => new WaitsError(502, 'unavailable', DOWN, 'unavailable')

async function call(path: string, init: { method?: string; body?: string } = {}): Promise<Response> {
  let res: Response
  try {
    res = await fetch(`/wait-api/${path}`, {
      method: init.method ?? 'GET',
      body: init.body,
      credentials: 'same-origin',
      headers: { Accept: 'application/json', ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    })
  } catch {
    throw new WaitsError(0, 'network', 'No se pudo conectar con el control de tiempo de espera', 'network')
  }
  if (res.status === 401) throw new ApiError(401, 'unauthorized', 'Sesión no válida')
  if (res.ok) {
    // nginx may answer 200 with the SPA's index.html when the service is not deployed: that is not an answer
    if (!res.headers.get('content-type')?.includes('application/json')) throw unavailable()
    return res
  }
  const parsed = (await res.json().catch(() => ({}))) as { error?: unknown }
  const reason = typeof parsed.error === 'string' ? parsed.error : ''
  const message = MESSAGES[reason]
  if (message) throw new WaitsError(res.status, reason, message)
  if (res.status === 502 || res.status === 503 || res.status === 504 || res.status === 404) throw unavailable()
  if (res.status === 429) throw new WaitsError(429, 'rate_limited', 'Demasiados intentos, probá en un minuto')
  throw new WaitsError(res.status, reason, `Error del servidor (${res.status})`)
}

const json = async <T>(res: Response) => {
  try {
    return (await res.json()) as T
  } catch {
    throw unavailable()
  }
}

export async function fetchGeofenceConfigs(): Promise<GeofenceWaitConfigs> {
  const body = await json<GeofenceWaitConfigs | null>(await call('geofences'))
  // A 200 that is not the expected shape (a proxy page, a version mismatch) is not an answer
  if (!body || !Array.isArray(body.items) || typeof body.canEdit !== 'boolean') throw unavailable()
  return body
}

export async function saveGeofenceConfig(geofenceId: number, input: GeofenceWaitInput): Promise<GeofenceWaitConfig> {
  return json<GeofenceWaitConfig>(await call(`geofences/${geofenceId}`, { method: 'PUT', body: JSON.stringify(input) }))
}
