import { ApiError } from '@/api'

// Trip meter and daily km: served by the cas-odometer service (published by the app's nginx at /odometer-api/).
// Like cas-share, it is an own service that validates the session against Traccar, not part of the Traccar adapter.

export type LiveError = 'traccar_unavailable' | 'technical_token_missing' | 'technical_token_no_access' | 'no_position'

export interface Meter {
  deviceId: number
  baselineKm: number | null
  baselineSource: string | null
  baselineAt: string
  canReset: boolean
  currentKm: number | null
  currentSource: string | null
  positionAt: string | null
  /** null when there is no reading or the odometer source differs from the baseline's */
  partialKm: number | null
  sourceMismatch: boolean
  clamped: boolean
  todayKm: number | null
  liveError: LiveError | null
}

export interface Trip {
  id: number
  deviceId: number
  startedAt: string
  endedAt: string
  /** null when the odometer source changed (no number is invented) */
  km: number | null
  source: string | null
  sourceMismatch: boolean
  clamped: boolean
  userName: string | null
  note: string | null
  canEdit: boolean
}

export interface DailyRow {
  deviceId: number
  /** Local date YYYY-MM-DD */
  date: string
  km: number
  /** "missing" and "none" mean there is no stored reading for that day */
  source: string
}

export interface DailyReport {
  devices: { id: number; name: string }[]
  rows: DailyRow[]
  /** Last day the report can cover (today is not included); null until the first day closes */
  lastClosedDate: string | null
}

export interface ResetResult {
  trip: Trip
  meter: Meter
}

/** Error answered by the service as `{ error: code }`; `reason` keeps that code so the UI can pick a message */
export class OdometerError extends ApiError {
  readonly reason: string
  constructor(status: number, reason: string, message: string, code: ApiError['code'] = 'server') {
    super(status, code, message)
    this.reason = reason
  }
}

const MESSAGES: Record<string, string> = {
  stale_meter: 'Alguien más ya puso a cero este parcial. Se actualizaron los valores.',
  no_position: 'La unidad todavía no reportó una posición, no se puede poner a cero.',
  no_baseline: 'El parcial todavía no tiene un punto de partida, probá de nuevo en unos minutos.',
  readonly: 'Tu usuario es de solo lectura.',
  forbidden_device: 'Tu usuario no tiene acceso a esta unidad.',
  forbidden_origin: 'La solicitud fue rechazada. Recargá la página e intentá de nuevo.',
  traccar_unavailable: 'No se pudo leer la posición del equipo. Probá de nuevo en unos minutos.',
  technical_token_missing: 'El servicio de kilometraje no está configurado todavía. Avisá a un administrador.',
  technical_token_no_access: 'El servicio de kilometraje no tiene acceso a esta unidad. Avisá a un administrador.',
  no_meter: 'Este parcial todavía no está listo. Recargá en unos minutos.',
  invalid_body: 'La solicitud no es válida. Recargá la página e intentá de nuevo.',
  body_too_large: 'La nota es demasiado larga.',
  content_type: 'La solicitud no es válida. Recargá la página e intentá de nuevo.',
  invalid_note: 'La nota no puede superar los 500 caracteres.',
  not_found: 'El viaje ya no existe.',
  range_too_large: 'El rango es demasiado grande: hasta 31 días para todas las unidades y 366 para una sola.',
  too_many_devices: 'Hay demasiadas unidades para consultarlas juntas. Elegí una sola unidad.',
  invalid_range: 'Las fechas no son válidas.',
  invalid_devices: 'La selección de unidades no es válida.',
}

async function call(path: string, init: RequestInit = {}): Promise<Response> {
  let res: Response
  try {
    res = await fetch(`/odometer-api/${path}`, {
      credentials: 'include',
      ...init,
      // The service requires JSON on writes (CSRF defense)
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...init.headers },
    })
  } catch {
    throw new OdometerError(0, 'network', 'No se pudo conectar con el servicio de kilometraje', 'network')
  }
  if (res.status === 401) throw new ApiError(401, 'unauthorized', 'Sesión no válida')
  if (res.ok) return res.status === 204 ? res : jsonOnly(res)
  // nginx (rate limit, missing service) and proxies may answer with something other than the service's JSON
  const body = (await res.json().catch(() => ({}))) as { error?: unknown }
  const reason = typeof body.error === 'string' ? body.error : ''
  if (MESSAGES[reason]) throw new OdometerError(res.status, reason, MESSAGES[reason])
  if (res.status === 502 || res.status === 503 || res.status === 504 || res.status === 404) {
    throw new OdometerError(res.status, reason || 'unavailable', 'El servicio de kilometraje no responde ahora, probá de nuevo en unos minutos', 'unavailable')
  }
  if (res.status === 429) throw new OdometerError(429, 'rate_limited', 'Demasiados intentos, probá en un minuto')
  throw new OdometerError(res.status, reason, `Error del servidor (${res.status})`)
}

const unavailable = () =>
  new OdometerError(502, 'unavailable', 'El servicio de kilometraje no responde ahora, probá de nuevo en unos minutos', 'unavailable')

/** nginx may answer 200 with the SPA's index.html when the service is not deployed: that is not an answer */
function jsonOnly(res: Response): Response {
  if (!res.headers.get('content-type')?.includes('application/json')) throw unavailable()
  return res
}

const json = async <T>(res: Response) => {
  try {
    return (await res.json()) as T
  } catch {
    throw unavailable()
  }
}

export async function fetchMeter(deviceId: number): Promise<Meter> {
  return json<Meter>(await call(`meter/${deviceId}`))
}

export async function resetMeter(deviceId: number, expectedBaselineAt: string, note: string): Promise<ResetResult> {
  const trimmed = note.trim()
  return json<ResetResult>(
    await call(`meter/${deviceId}/reset`, {
      method: 'POST',
      body: JSON.stringify({ expectedBaselineAt, ...(trimmed ? { note: trimmed } : {}) }),
    }),
  )
}

/** Trips of the given devices between two local dates (YYYY-MM-DD, both included), newest first */
export async function fetchTrips(deviceIds: number[] | 'all', from: string, to: string): Promise<Trip[]> {
  const q = new URLSearchParams({ deviceIds: deviceIds === 'all' ? 'all' : deviceIds.join(','), from, to })
  return (await json<{ trips: Trip[] }>(await call(`trips?${q}`))).trips
}

export async function updateTripNote(id: number, note: string | null): Promise<Trip> {
  return json<Trip>(await call(`trips/${id}`, { method: 'PATCH', body: JSON.stringify({ note }) }))
}

export async function deleteTrip(id: number): Promise<void> {
  await call(`trips/${id}`, { method: 'DELETE' })
}

/** Km per device and closed day between two local dates (YYYY-MM-DD, both included) */
export async function fetchDaily(deviceIds: number[] | 'all', from: string, to: string): Promise<DailyReport> {
  const q = new URLSearchParams({ deviceIds: deviceIds === 'all' ? 'all' : deviceIds.join(','), from, to })
  return json<DailyReport>(await call(`daily?${q}`))
}

/** Episodio de ralentí (motor encendido sin moverse) calculado por cas-odometer con las posiciones del día */
export interface IdleEpisode {
  deviceId: number
  startedAt: string
  endedAt: string
  durationMs: number
  lat: number
  lng: number
  /** Día local (YYYY-MM-DD) en que empezó; una detención que cruza la medianoche figura partida en dos días */
  date: string
}

export interface IdleReport {
  /** processedDays: días cerrados del período que ya están calculados para ese vehículo */
  devices: { id: number; name: string; processedDays: number }[]
  episodes: IdleEpisode[]
  /** Días cerrados del período (hoy no se calcula) */
  closedDays: number
  lastClosedDate: string | null
}

export interface IdleToday {
  deviceId: number
  /** Día local, YYYY-MM-DD */
  date: string
  episodes: { startedAt: string; endedAt: string; durationMs: number }[]
}

/** Ralentí de un vehículo en lo que va de hoy; el servicio lo recalcula cada 2 minutos */
export async function fetchIdleToday(deviceId: number): Promise<IdleToday> {
  return json<IdleToday>(await call(`idle/today/${deviceId}`))
}

/** Ralentí de los vehículos en los días cerrados entre dos fechas locales (YYYY-MM-DD, ambas incluidas) */
export async function fetchIdle(deviceIds: number[], from: string, to: string): Promise<IdleReport> {
  const q = new URLSearchParams({ deviceIds: deviceIds.join(','), from, to })
  return json<IdleReport>(await call(`idle?${q}`))
}
