import { ApiError } from '@/api'
import { messageForCode, messageForFieldErrors, TripsError, type FieldError } from './errors'

// Trips and remitos: served by the cas-docs service (published by the app's nginx at /docs-api/), behind the casTrips gate.
// Like documents/service.ts, authentication is the session cookie and nothing here talks to Traccar directly.
// Verdicts, stop statuses and the stop temperature come from the server; the client never recomputes them.

export type TripVerdict = 'compliant' | 'deviation' | 'no_data' | 'insufficient_coverage' | 'not_applicable'
export type StopShape = 'circle' | 'polygon'

export interface RemitoFile {
  id: string
  name: string
  mime: string
  size: number
  uploadedAt: string
}

export interface RemitoLine {
  id: number
  position: number
  product: string
  quantity: number
  unit: string | null
  lot: string | null
  tempMin: number | null
  tempMax: number | null
  coldChain: boolean
}

export interface Remito {
  id: number
  tripId: number
  number: string
  customer: string
  destination: string | null
  notes: string | null
  lines: RemitoLine[]
  files: RemitoFile[]
  /** Planned stop it is delivered at; null is trip-level */
  stopId: number | null
  createdAt: string
  createdBy: number | null
  updatedAt: string | null
  updatedBy: number | null
}

export interface TripStop {
  id: number
  tripId: number
  /** Planned order, dense from 0 */
  position: number
  geofenceId: number
  /** Frozen when the stop was added */
  name: string
  /** null: the geofence shape cannot be evaluated; it can be planned but never reports a visit */
  shape: StopShape | null
  addedAt: string
  addedBy: number | null
}

export interface TripHeader {
  id: number
  deviceId: number
  startedAt: string
  closedAt: string | null
  notes: string | null
  verdict: TripVerdict | null
  distanceM: number | null
  coverage: number | null
  snapshotVersion: number | null
  createdAt: string
  createdBy: number | null
  closedBy: number | null
  updatedAt: string | null
  updatedBy: number | null
}

/** Live state of a planned stop of an OPEN trip, written by the worker; the client never recomputes it */
export interface StopProgressEntry {
  stopId: number
  status: 'pending' | 'inside' | 'completed'
  supported: boolean
  arrivalAt: string | null
  /** The unit was already inside when the trip began: `arrivalAt` is not a real arrival */
  arrivalClipped: boolean
  departureAt: string | null
  /** Later visits, shown only: they never produce emails */
  extraVisits: { arrivalAt: string; departureAt: string | null }[]
}

/** `available: false`: the worker has not saved progress yet (or no Traccar token); the planned stops still come from the trip */
export interface StopProgressDetail {
  available: boolean
  updatedAt: string | null
  stops: StopProgressEntry[]
}

export interface Trip extends TripHeader {
  /** Frozen evidence written at close, null while open. Read it with `readSnapshot` */
  snapshot: unknown
  remitos: Remito[]
  stops: TripStop[]
  /** Only in GET /trips/:id; null for closed trips (the snapshot is authoritative) and absent in other responses */
  stopProgress?: StopProgressDetail | null
}

export interface StopProgressSummary {
  completed: number
  total: number
}

/** `stopProgress` is null when closed, without stops, or not evaluated yet */
export type TripListItem = TripHeader & { deviceName: string; remitoCount: number; stopCount: number; stopProgress?: StopProgressSummary | null }

export interface Geofence {
  id: number
  name: string
  shape: StopShape | null
  supported: boolean
  reason?: string
}

export interface TripsQuery {
  status?: 'open' | 'closed'
  /** ISO instants; closed trips need both, at most 31 days apart */
  from?: string
  to?: string
  /** An empty array means "no devices" and never reaches the service */
  deviceIds?: number[]
}

export interface OpenTripInput {
  startedAt?: string
  notes?: string | null
  /** Geofence ids, in planned order */
  stops?: number[]
}

export interface LineInput {
  product: string
  quantity: number
  unit?: string | null
  lot?: string | null
  tempMin?: number | null
  tempMax?: number | null
}

export interface RemitoInput {
  number: string
  customer: string
  destination?: string | null
  notes?: string | null
  lines?: LineInput[]
  /** null (or absent) is trip-level */
  stopId?: number | null
}

/** Only the keys present are changed; `lines` replaces all the lines, `stopId: null` clears the link */
export type RemitoPatch = Partial<RemitoInput>

const GENERIC_INVALID = 'Los datos no son válidos. Revisalos e intentá de nuevo.'
const DOWN = 'El servicio de viajes no responde ahora, probá de nuevo en unos minutos'

// nginx answers some limits itself, with no JSON body
const BY_STATUS: Record<number, string> = { 413: 'file_too_large', 415: 'unsupported_file' }

const unavailable = () => new TripsError(502, 'unavailable', DOWN, 'unavailable')

interface Call {
  method?: string
  body?: BodyInit
  headers?: Record<string, string>
}

async function call(path: string, { method = 'GET', body, headers = {} }: Call = {}): Promise<Response> {
  let res: Response
  try {
    res = await fetch(`/docs-api/${path}`, { method, body, credentials: 'same-origin', headers: { Accept: 'application/json', ...headers } })
  } catch {
    throw new TripsError(0, 'network', 'No se pudo conectar con el servicio de viajes', 'network')
  }
  if (res.status === 401) throw new ApiError(401, 'unauthorized', 'Sesión no válida')
  if (res.ok) {
    // nginx may answer 200 with the SPA's index.html when the service is not deployed: that is not an answer
    if (res.status !== 204 && !res.headers.get('content-type')?.includes('application/json')) throw unavailable()
    return res
  }
  const parsed = (await res.json().catch(() => ({}))) as { error?: unknown; errors?: unknown }
  if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
    const fields = parsed.errors.filter((e): e is FieldError => !!e && typeof (e as FieldError).code === 'string').map((e) => ({ code: e.code, field: String(e.field ?? '') }))
    if (fields.length > 0) throw new TripsError(res.status, fields[0]!.code, messageForFieldErrors(fields), 'server', fields)
  }
  const reason = typeof parsed.error === 'string' ? parsed.error : (BY_STATUS[res.status] ?? '')
  const message = messageForCode(reason)
  if (message) throw new TripsError(res.status, reason, message)
  if (res.status === 502 || res.status === 503 || res.status === 504 || res.status === 404) throw unavailable()
  if (res.status === 429) throw new TripsError(429, 'rate_limited', 'Demasiados intentos, probá en un minuto')
  throw new TripsError(res.status, reason, `Error del servidor (${res.status})`)
}

const json = async <T>(res: Response) => {
  try {
    return (await res.json()) as T
  } catch {
    throw unavailable()
  }
}

const JSON_HEADERS = { 'Content-Type': 'application/json' }
const send = (method: string, body: unknown) => ({ method, body: JSON.stringify(body), headers: JSON_HEADERS })

export function tripsQueryString(q: TripsQuery): string {
  const p = new URLSearchParams()
  if (q.status) p.set('status', q.status)
  if (q.from) p.set('from', q.from)
  if (q.to) p.set('to', q.to)
  if (q.deviceIds) p.set('deviceIds', q.deviceIds.join(','))
  return p.toString()
}

export async function listTrips(q: TripsQuery): Promise<{ trips: TripListItem[]; truncated: boolean }> {
  if (q.deviceIds && q.deviceIds.length === 0) return { trips: [], truncated: false }
  const qs = tripsQueryString(q)
  return json(await call(qs ? `trips?${qs}` : 'trips'))
}

export async function listDeviceTrips(deviceId: number): Promise<{ canEdit: boolean; trips: TripHeader[] }> {
  return json(await call(`devices/${deviceId}/trips`))
}

export async function getTrip(id: number): Promise<{ canEdit: boolean; trip: Trip }> {
  return json(await call(`trips/${id}`))
}

/** `warnings` is present only when something was planned that cannot be evaluated (`unsupported_geometry`) */
export async function openTrip(deviceId: number, input: OpenTripInput = {}): Promise<Trip & { warnings?: string[] }> {
  return json(await call(`devices/${deviceId}/trips`, send('POST', input)))
}

export async function patchTrip(id: number, input: { notes: string | null }): Promise<Trip> {
  return json(await call(`trips/${id}`, send('PATCH', input)))
}

export async function deleteTrip(id: number): Promise<void> {
  await call(`trips/${id}`, { method: 'DELETE' })
}

/** Closes the trip at `endedAt` (default: now, on the server). Slow: the server reads the positions from Traccar */
export async function closeTrip(id: number, endedAt?: string): Promise<Trip> {
  return json(await call(`trips/${id}/close`, send('POST', endedAt ? { endedAt } : {})))
}

export async function addStop(tripId: number, geofenceId: number): Promise<{ stop: TripStop; warnings: string[] }> {
  return json(await call(`trips/${tripId}/stops`, send('POST', { geofenceId })))
}

export async function removeStop(tripId: number, stopId: number): Promise<void> {
  await call(`trips/${tripId}/stops/${stopId}`, { method: 'DELETE' })
}

/** `stopIds` must be every stop of the trip, in the new order */
export async function reorderStops(tripId: number, stopIds: number[]): Promise<{ stops: TripStop[] }> {
  return json(await call(`trips/${tripId}/stops/order`, send('PUT', { stopIds })))
}

export async function addRemito(tripId: number, input: RemitoInput): Promise<Remito> {
  return json(await call(`trips/${tripId}/remitos`, send('POST', input)))
}

export async function patchRemito(id: number, patch: RemitoPatch): Promise<Remito> {
  return json(await call(`remitos/${id}`, send('PATCH', patch)))
}

export async function deleteRemito(id: number): Promise<void> {
  await call(`remitos/${id}`, { method: 'DELETE' })
}

/** The raw file is the body; the service reads its type from Content-Type and its name from X-File-Name */
export async function uploadRemitoFile(remitoId: number, file: File): Promise<RemitoFile> {
  return json(await call(`remitos/${remitoId}/files`, { method: 'POST', body: file, headers: { 'Content-Type': file.type, 'X-File-Name': encodeURIComponent(file.name) } }))
}

export async function deleteRemitoFile(remitoId: number, fileId: string): Promise<void> {
  await call(`remitos/${remitoId}/files/${encodeURIComponent(fileId)}`, { method: 'DELETE' })
}

/** Authenticated URL of a proof file: shown inline, or as a download. Readable on closed trips too */
export const remitoFileUrl = (remitoId: number, fileId: string, download = false) =>
  `/docs-api/remitos/${remitoId}/files/${encodeURIComponent(fileId)}${download ? '?download=1' : ''}`

/** The caller's visible geofences, through the service (never Traccar directly); the geometry stays server-side */
export async function listGeofences(): Promise<{ geofences: Geofence[] }> {
  return json(await call('geofences'))
}

export { GENERIC_INVALID }
