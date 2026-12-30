import { ApiError } from '@/api'

// Pedidos de fotos y videos: los atiende el servicio cas-camera (publicado por el nginx de la app en /camera-api/)

export type CameraKind = 'photo' | 'video'
export type CameraSide = 'front' | 'rear'

export interface CameraOrder {
  kind: CameraKind
  cameras: CameraSide[]
  /** Solo video: inicio, en segundos unix */
  from?: number
  /** Solo video: segundos */
  duration?: number
}

export interface CameraRequest {
  kind: CameraKind
  cameras: CameraSide[]
  from: number | null
  duration: number | null
  state: 'waiting' | 'sending' | 'done' | 'failed'
  failure: string | null
  sentAt: string
  userName: string
}

export interface UnitCamera {
  photo: CameraSide[]
  video: CameraSide[]
  request: CameraRequest | null
}

const MESSAGES: Record<string, string> = {
  unit_offline: 'La unidad no está conectada en este momento. Probá de nuevo en unos minutos.',
  request_pending: 'Ya hay un pedido en curso para esta unidad. Esperá a que termine.',
  too_recent: 'Ese momento es muy reciente. Elegí uno un poco anterior.',
  too_old: 'La cámara guarda hasta 40 horas de video. Elegí un momento más reciente.',
  invalid_time: 'La fecha y hora no son válidas.',
  invalid_duration: 'La duración no es válida.',
  camera_not_available: 'Esa cámara no está disponible en esta unidad.',
  no_camera: 'Esta unidad no tiene cámara configurada.',
  forbidden_device: 'Tu usuario no tiene acceso a esta unidad.',
  forbidden_origin: 'La solicitud fue rechazada. Recargá la página e intentá de nuevo.',
  unauthorized: 'Tu sesión venció. Volvé a ingresar.',
  traccar_unavailable: 'No se pudo enviar el pedido. Probá de nuevo en unos minutos.',
}

const FAILURES: Record<string, string> = {
  busy: 'La cámara está enviando otro archivo. Probá de nuevo en unos minutos.',
  no_card: 'La cámara tiene un problema con la tarjeta de memoria.',
  no_footage: 'La cámara no tiene grabación de ese momento. Puede que estuviera apagada.',
  ignition_off: 'La unidad está sin contacto y la cámara no responde.',
  camera_missing: 'La cámara no está conectada al equipo.',
  device_error: 'La cámara no pudo completar el pedido. Probá de nuevo.',
  timeout: 'El archivo no llegó a tiempo. Si la unidad tiene poca señal, puede aparecer más tarde.',
}

export const failureText = (failure: string | null) => FAILURES[failure ?? ''] ?? FAILURES.device_error

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(`/camera-api${path}`, { credentials: 'include', ...init })
  } catch {
    throw new ApiError(0, 'network', 'No se pudo conectar con el servidor')
  }
  // Sin el servicio, el servidor puede responder la página de la app en vez de JSON
  const body = (await res.json().catch(() => null)) as ({ error?: string } & T) | null
  if (!res.ok || !body) {
    const text = MESSAGES[body?.error ?? ''] ?? 'No se pudo completar el pedido. Probá de nuevo en unos minutos.'
    throw new ApiError(res.status, res.status === 401 ? 'unauthorized' : 'server', text)
  }
  return body
}

export const fetchUnitCamera = (unitId: number) => call<UnitCamera>(`/units/${unitId}`)

export const requestCamera = (unitId: number, order: CameraOrder) =>
  call<CameraRequest>(`/units/${unitId}/requests`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(order),
  })
