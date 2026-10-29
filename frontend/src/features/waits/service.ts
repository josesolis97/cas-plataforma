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

export type SensorMode = 'equals' | 'rising'
export type SensorValue = boolean | number | string

/**
 * Optional operation sensor of a unit. `rising` is stored under that name by the service but means "edge to the target value":
 * it fires when a known previous value differs and the current one equals `value`.
 */
export interface SensorInput {
  attributeKey: string
  mode: SensorMode
  value: SensorValue
}

/** An attribute the unit reports now, with a sample value, so the admin picks a real key */
export interface ReportedAttribute {
  key: string
  value: SensorValue
  type: 'boolean' | 'number' | 'string'
  /** A string cut at 64 characters: the sample is not the real value */
  truncated?: true
}

/** A wait on the live list: open, or closed by an exit within the last 10 minutes (the unit may still come back) */
export interface LiveWait {
  id: number
  status: 'open' | 'closed'
  deviceId: number
  deviceName: string
  /** null when the caller cannot see the geofence */
  geofenceId: number | null
  /** "Geocerca de otro cliente" when the caller cannot see it */
  geofenceName: string
  startedAt: string
  sensorAt: string | null
  endedAt: string | null
  /** Waiting minutes as of `asOf` (up to the sensor, or the exit) */
  waitMinutes: number
  thresholdMin: number
  exceeded: boolean
  phase: 'waiting' | 'operation'
  /** The device's last position of any kind is over 2 h old */
  noSignal: boolean
  lowConfidence: boolean
}

export interface LiveWaits {
  /** Server time of the answer */
  asOf: string
  detector: { enabled: boolean }
  /** Open waits only, after the visibility filter */
  counts: { waiting: number; exceeded: number }
  items: LiveWait[]
}

export type WaitEndReason = 'exit' | 'closed_by_config' | 'device_removed'

/** One row of the "Tiempos de espera" report: the ten columns plus the end reason and the approximate flag */
export interface WaitReportRow {
  id: number
  status: 'open' | 'closed'
  deviceId: number
  deviceName: string
  /** null when the caller cannot see the geofence */
  geofenceId: number | null
  /** "Geocerca de otro cliente" when the caller cannot see it */
  geofenceName: string
  startedAt: string
  sensorAt: string | null
  /** null while the wait is open */
  endedAt: string | null
  waitMinutes: number
  /** null when the unit has no sensor or it never fired */
  operationMinutes: number | null
  /** The limit the wait had when it opened */
  thresholdMin: number
  exceeded: boolean
  sinOperacion: boolean
  lowConfidence: boolean
  endReason: WaitEndReason | null
}

export interface WaitReport {
  /** More waits matched than the cap: items are the newest ones */
  truncated: boolean
  items: WaitReportRow[]
}

export interface WaitReportQuery {
  /** Buenos Aires calendar days, YYYY-MM-DD, on the ENTRY time */
  from: string
  to: string
  /** null: every unit the caller sees */
  deviceIds: number[] | null
  /** null: every geofence */
  geofenceId: number | null
  exceeded: boolean
  sinOperacion: boolean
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
  admin_only: 'Solo un administrador puede configurar el sensor.',
  invalid_attribute_key: 'La clave del atributo no es válida: usá letras, números y guion bajo (hasta 64).',
  invalid_mode: 'La condición no es válida.',
  invalid_value: 'El valor no es válido: texto de hasta 64 caracteres, un número o verdadero/falso.',
}

/** Where the target is a unit, the generic "geofence" wording would be wrong */
const UNIT_MESSAGES: Record<string, string> = {
  not_found: 'La unidad ya no existe o no tenés acceso a ella.',
  traccar_unavailable: 'No se pudo verificar tu acceso a la unidad. Probá de nuevo en unos minutos.',
}

/** The live list only reads: the generic "geofence" wording would be wrong */
const LIVE_MESSAGES: Record<string, string> = {
  traccar_unavailable: 'No se pudo verificar tu acceso. Probá de nuevo en unos minutos.',
}

/** The report validates its range and filters */
const REPORT_MESSAGES: Record<string, string> = {
  invalid_date: 'Las fechas no son válidas.',
  invalid_range: 'La fecha "hasta" debe ser posterior o igual a "desde".',
  range_too_large: 'El rango máximo es de 92 días.',
  invalid_filter: GENERIC_INVALID,
  traccar_unavailable: 'No se pudo verificar tu acceso. Probá de nuevo en unos minutos.',
}

const unavailable = () => new WaitsError(502, 'unavailable', DOWN, 'unavailable')

async function call(path: string, init: { method?: string; body?: string; messages?: Record<string, string> } = {}): Promise<Response> {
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
  if (res.status === 204) return res
  if (res.ok) {
    // nginx may answer 200 with the SPA's index.html when the service is not deployed: that is not an answer
    if (!res.headers.get('content-type')?.includes('application/json')) throw unavailable()
    return res
  }
  const parsed = (await res.json().catch(() => ({}))) as { error?: unknown }
  const reason = typeof parsed.error === 'string' ? parsed.error : ''
  const message = init.messages?.[reason] ?? MESSAGES[reason]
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

const device = (id: number, tail: string) => `devices/${id}/${tail}`
const unit = { messages: UNIT_MESSAGES }

/** null when the unit has no sensor */
export async function fetchSensor(deviceId: number): Promise<SensorInput | null> {
  const body = await json<{ sensor?: SensorInput | null } | null>(await call(device(deviceId, 'sensor'), unit))
  if (!body || body.sensor === undefined) throw unavailable()
  return body.sensor
}

export async function saveSensor(deviceId: number, input: SensorInput): Promise<void> {
  await call(device(deviceId, 'sensor'), { ...unit, method: 'PUT', body: JSON.stringify(input) })
}

export async function clearSensor(deviceId: number): Promise<void> {
  await call(device(deviceId, 'sensor'), { ...unit, method: 'DELETE' })
}

export async function fetchAttributes(deviceId: number): Promise<ReportedAttribute[]> {
  const body = await json<{ attributes?: ReportedAttribute[] } | null>(await call(device(deviceId, 'attributes'), unit))
  if (!body || !Array.isArray(body.attributes)) throw unavailable()
  return body.attributes
}

export async function fetchLiveWaits(): Promise<LiveWaits> {
  const body = await json<LiveWaits | null>(await call('waits/live', { messages: LIVE_MESSAGES }))
  const ok =
    body &&
    typeof body.asOf === 'string' &&
    Array.isArray(body.items) &&
    typeof body.counts?.exceeded === 'number' &&
    typeof body.counts?.waiting === 'number' &&
    typeof body.detector?.enabled === 'boolean'
  // A 200 that is not the expected shape (a proxy page, a version mismatch) is not an answer
  if (!ok) throw unavailable()
  return body
}

export async function fetchWaitReport(q: WaitReportQuery): Promise<WaitReport> {
  const params = new URLSearchParams({ from: q.from, to: q.to })
  for (const id of q.deviceIds ?? []) params.append('deviceId', String(id))
  if (q.geofenceId !== null) params.set('geofenceId', String(q.geofenceId))
  if (q.exceeded) params.set('exceeded', '1')
  if (q.sinOperacion) params.set('sinOperacion', '1')
  const body = await json<WaitReport | null>(await call(`waits?${params}`, { messages: REPORT_MESSAGES }))
  // A 200 that is not the expected shape (a proxy page, a version mismatch) is not an answer
  if (!body || typeof body.truncated !== 'boolean' || !Array.isArray(body.items)) throw unavailable()
  return body
}
