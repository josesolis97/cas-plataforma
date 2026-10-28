import { ApiError } from '@/api'
import type { DocStatus, DocType, ExpiryStatus } from './status'

// Vehicle documents: served by the cas-docs service (published by the app's nginx at /docs-api/).
// Like cas-odometer, it validates the session against Traccar and is not part of the Traccar adapter.
// Status and days left come from the server (Buenos Aires day); the client never recomputes them.

export interface DocFile {
  name: string
  mime: string
  size: number
  uploadedAt: string
}

export interface DocView {
  id: number
  deviceId: number
  type: DocType
  /** YYYY-MM-DD; null means "Sin vencimiento" */
  expiresOn: string | null
  daysLeft: number | null
  status: DocStatus
  number: string | null
  issuer: string | null
  notes: string | null
  file: DocFile | null
}

export interface DeviceDocuments {
  asOf: string
  /** Instant of the next Buenos Aires midnight, when every status may change */
  nextRolloverAt: string
  canEdit: boolean
  documents: DocView[]
  missingTypes: DocType[]
}

/** One row of the fleet-wide list: a document, or a type the vehicle has no document for */
export type ExpiryItem =
  | (DocView & { kind: 'document'; deviceName: string })
  | { kind: 'missing'; deviceId: number; deviceName: string; type: DocType; status: 'missing'; daysLeft: null }

export interface Expiries {
  asOf: string
  /** Instant of the next Buenos Aires midnight, when every status may change */
  nextRolloverAt: string
  canEdit: boolean
  /** proximo + critico + vencido, as the server counts them */
  alertCount: number
  /** Already sorted by the server (soonest first, then no expiry, then missing) */
  items: ExpiryItem[]
}

export interface DocInput {
  /** Only on create */
  type?: DocType
  /** null clears the date */
  expiresOn?: string | null
  number?: string | null
  issuer?: string | null
  notes?: string | null
}

export type { DocStatus, DocType, ExpiryStatus }

export const MAX_FILE_BYTES = 10 * 1024 * 1024
export const FILE_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const
/** Value for the `accept` attribute of the file input */
export const FILE_ACCEPT = FILE_TYPES.join(',')

/** Error answered by the service as `{ error: code }`; `reason` keeps that code so the UI can pick a message */
export class DocsError extends ApiError {
  readonly reason: string
  constructor(status: number, reason: string, message: string, code: ApiError['code'] = 'server') {
    super(status, code, message)
    this.reason = reason
  }
}

const GENERIC_INVALID = 'Los datos no son válidos. Revisalos e intentá de nuevo.'
const RELOAD = 'La solicitud fue rechazada. Recargá la página e intentá de nuevo.'
const TOO_LARGE = 'El archivo supera el máximo de 10 MB.'
const UNSUPPORTED = 'El archivo debe ser PDF, JPG o PNG y su contenido tiene que coincidir con ese formato.'
const WRONG_TYPE = 'El archivo debe ser PDF, JPG o PNG.'
const EMPTY = 'El archivo está vacío.'
const DOWN = 'El servicio de documentos no responde ahora, probá de nuevo en unos minutos'

const MESSAGES: Record<string, string> = {
  duplicate_type: 'Este vehículo ya tiene un documento de ese tipo. Editá el existente.',
  unsupported_file: UNSUPPORTED,
  content_type: WRONG_TYPE,
  file_too_large: TOO_LARGE,
  body_too_large: GENERIC_INVALID,
  busy: 'El servidor está recibiendo otras subidas. Probá de nuevo en unos segundos.',
  insufficient_storage: 'No hay espacio de almacenamiento disponible. Avisá a un administrador.',
  empty_file: EMPTY,
  traccar_unavailable: 'No se pudo verificar tu acceso a la unidad. Probá de nuevo en unos minutos.',
  forbidden_origin: RELOAD,
  readonly: 'Tu usuario es de solo lectura.',
  not_found: 'El documento ya no existe o no tenés acceso a esta unidad.',
  invalid_date: 'La fecha de vencimiento no es válida.',
  invalid_field: 'Alguno de los datos es demasiado largo o no es válido.',
  invalid_type: 'El tipo de documento no es válido.',
  invalid_file_name: 'El nombre del archivo no es válido.',
  invalid_body: GENERIC_INVALID,
  invalid_id: GENERIC_INVALID,
}

// nginx answers some limits itself, with no JSON body
const BY_STATUS: Record<number, string> = { 413: 'file_too_large', 415: 'unsupported_file' }

const unavailable = () => new DocsError(502, 'unavailable', DOWN, 'unavailable')

/** Copy that differs when the failing request is the list of a device, not one document */
const LIST_MESSAGES: Record<string, string> = { not_found: 'No tenés acceso a los documentos de esta unidad.' }

function messageFor(reason: string, overrides: Record<string, string> = {}): string | undefined {
  return overrides[reason] ?? MESSAGES[reason] ?? (reason.startsWith('invalid_') ? GENERIC_INVALID : undefined)
}

interface Call {
  method?: string
  /** JSON body, or the raw file on uploads */
  body?: BodyInit
  headers?: Record<string, string>
  /** Per-request message overrides, by error code */
  messages?: Record<string, string>
}

const EXPIRIES_MESSAGES: Record<string, string> = {
  traccar_unavailable: 'No se pudieron cargar los vencimientos ahora. Probá de nuevo en unos minutos.',
}

async function call(path: string, { method = 'GET', body, headers = {}, messages }: Call = {}): Promise<Response> {
  let res: Response
  try {
    res = await fetch(`/docs-api/${path}`, { method, body, credentials: 'same-origin', headers: { Accept: 'application/json', ...headers } })
  } catch {
    throw new DocsError(0, 'network', 'No se pudo conectar con el servicio de documentos', 'network')
  }
  if (res.status === 401) throw new ApiError(401, 'unauthorized', 'Sesión no válida')
  if (res.ok) {
    // nginx may answer 200 with the SPA's index.html when the service is not deployed: that is not an answer
    if (res.status !== 204 && !res.headers.get('content-type')?.includes('application/json')) throw unavailable()
    return res
  }
  const parsed = (await res.json().catch(() => ({}))) as { error?: unknown }
  const reason = typeof parsed.error === 'string' ? parsed.error : (BY_STATUS[res.status] ?? '')
  const message = messageFor(reason, messages)
  if (message) throw new DocsError(res.status, reason, message)
  if (res.status === 502 || res.status === 503 || res.status === 504 || res.status === 404) throw unavailable()
  if (res.status === 429) throw new DocsError(429, 'rate_limited', 'Demasiados intentos, probá en un minuto')
  throw new DocsError(res.status, reason, `Error del servidor (${res.status})`)
}

const json = async <T>(res: Response) => {
  try {
    return (await res.json()) as T
  } catch {
    throw unavailable()
  }
}

const JSON_HEADERS = { 'Content-Type': 'application/json' }

export async function fetchDocuments(deviceId: number): Promise<DeviceDocuments> {
  return json<DeviceDocuments>(await call(`devices/${deviceId}/documents`, { messages: LIST_MESSAGES }))
}

export async function fetchExpiries(): Promise<Expiries> {
  const body = await json<Expiries | null>(await call('expiries', { messages: EXPIRIES_MESSAGES }))
  // A 200 that is not the expected shape (a proxy page, a version mismatch) is not an answer: hide, do not render "undefined"
  if (!body || !Array.isArray(body.items) || typeof body.alertCount !== 'number') throw unavailable()
  return body
}

export async function createDocument(deviceId: number, input: DocInput): Promise<DocView> {
  return json<DocView>(await call(`devices/${deviceId}/documents`, { method: 'POST', body: JSON.stringify(input), headers: JSON_HEADERS }))
}

export async function updateDocument(id: number, input: DocInput): Promise<DocView> {
  return json<DocView>(await call(`documents/${id}`, { method: 'PATCH', body: JSON.stringify(input), headers: JSON_HEADERS }))
}

export async function deleteDocument(id: number): Promise<void> {
  await call(`documents/${id}`, { method: 'DELETE' })
}

/** The raw file is the body; the service reads its type from Content-Type and its name from X-File-Name */
export async function uploadFile(id: number, file: File): Promise<DocView> {
  return json<DocView>(
    await call(`documents/${id}/file`, {
      method: 'PUT',
      body: file,
      headers: { 'Content-Type': file.type, 'X-File-Name': encodeURIComponent(file.name) },
    }),
  )
}

export async function deleteFile(id: number): Promise<void> {
  await call(`documents/${id}/file`, { method: 'DELETE' })
}

/** Authenticated URL of the stored file: shown inline, or as a download */
export const fileUrl = (id: number, download = false) => `/docs-api/documents/${id}/file${download ? '?download=1' : ''}`

/** Client-side limits, checked before sending; the server enforces them again. Returns a message or null. */
export function validateFile(file: File): string | null {
  if (!(FILE_TYPES as readonly string[]).includes(file.type)) return WRONG_TYPE
  if (file.size === 0) return EMPTY
  if (file.size > MAX_FILE_BYTES) return TOO_LARGE
  return null
}
