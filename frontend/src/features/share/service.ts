import { ApiError } from '@/api'
import { errorMessage } from '@/api/errors'

// Links compartidos: los gestiona el servicio cas-share (el nginx de la app lo publica en /share-api/).
// No pasa por el adaptador de Traccar: es un servicio propio, que valida la sesión contra Traccar.

export const DURATIONS = [
  { hours: 1, label: '1 hora' },
  { hours: 24, label: '24 horas' },
  { hours: 168, label: '7 días' },
] as const

export type ShareTarget = { kind: 'device'; id: number } | { kind: 'group'; id: number }

export interface SharedLink {
  id: string
  kind: 'device' | 'group'
  objectId: number
  objectName: string
  url: string
  expiresAt: string
  createdAt: string
}

/** Share of any user, as seen by administrators (without the link itself: admins only manage them) */
export interface AdminSharedLink extends Omit<SharedLink, 'url'> {
  ownerName: string
  ownerEmail: string
}

/** 409 from the service: the object is already shared with a link that outlives the requested one */
export class AlreadySharedError extends ApiError {
  readonly activeUntil: string
  constructor(activeUntil: string) {
    super(409, 'server', 'Ya está compartida')
    this.activeUntil = activeUntil
  }
}

/** 409 from the service: the previous link expired moments ago and Traccar may still hold its expired user */
export class CooldownError extends ApiError {
  readonly availableAt: string
  constructor(availableAt: string) {
    super(409, 'server', 'El link anterior venció hace poco')
    this.availableAt = availableAt
  }
}

export interface CreatedShare {
  id: string
  url: string
  expiresAt: string
}

async function call(path: string, init: RequestInit = {}): Promise<Response> {
  let res: Response
  try {
    res = await fetch(`/share-api/${path}`, {
      credentials: 'include',
      ...init,
      // El servicio exige JSON en POST y DELETE (defensa contra CSRF)
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...init.headers },
    })
  } catch {
    throw new ApiError(0, 'network', 'No se pudo conectar con el servicio de links compartidos')
  }
  if (res.status === 401) throw new ApiError(401, 'unauthorized', 'Sesión no válida')
  // The service answers JSON with an `error` code; nginx (rate limit) and proxies may answer with something else
  const errorBody = async (): Promise<{ error?: string; activeUntil?: string; availableAt?: string }> =>
    res.status === 403 || res.status === 409 || res.status === 429 ? await res.clone().json().catch(() => ({})) : {}
  if (res.status === 403) {
    const { error } = await errorBody()
    if (error === 'temporary_user') throw new ApiError(403, 'server', 'Las cuentas de links compartidos no pueden compartir')
    if (error === 'forbidden_origin') throw new ApiError(403, 'server', 'La solicitud fue rechazada. Recargá la página e intentá de nuevo')
    if (error === 'admin_only') throw new ApiError(403, 'server', 'Solo un administrador puede hacer esto')
    throw new ApiError(403, 'server', 'Tu usuario no puede compartir este elemento')
  }
  if (res.status === 409) {
    const body = await errorBody()
    if (body.error === 'already_shared' && body.activeUntil) throw new AlreadySharedError(body.activeUntil)
    if (body.error === 'cooldown' && body.availableAt) throw new CooldownError(body.availableAt)
    if (body.error === 'identity_conflict') {
      throw new ApiError(409, 'server', 'Ya existe un usuario con la misma identidad en la plataforma: no se eliminó nada')
    }
    throw new ApiError(409, 'server', 'No se pudo completar la operación, probá de nuevo')
  }
  if (res.status === 404 && init.method !== 'DELETE') {
    throw new ApiError(404, 'unavailable', 'El servicio de links compartidos no responde')
  }
  if (res.status === 429) {
    const { error } = await errorBody()
    if (error === 'too_many_active') throw new ApiError(429, 'server', 'Hay demasiados links activos: revocá alguno antes de crear otro')
    throw new ApiError(429, 'server', 'Demasiados intentos, probá en un minuto')
  }
  if (res.status === 502 || res.status === 503 || res.status === 504) {
    throw new ApiError(res.status, 'unavailable', 'No se pudo completar la operación ahora, probá de nuevo en unos minutos')
  }
  if (!res.ok && res.status !== 404) throw new ApiError(res.status, 'server', errorMessage(res.status))
  return res
}

export async function createShare(target: ShareTarget, durationHours: number): Promise<CreatedShare> {
  const res = await call('', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      [target.kind === 'device' ? 'deviceId' : 'groupId']: target.id,
      durationHours,
    }),
  })
  return (await res.json()) as CreatedShare
}

export async function fetchMyShares(): Promise<SharedLink[]> {
  return (await (await call('mine')).json()) as SharedLink[]
}

export async function fetchAllShares(): Promise<AdminSharedLink[]> {
  return (await (await call('all')).json()) as AdminSharedLink[]
}

/** Solo administradores: elimina el usuario temporal y con él todos los links de ese dueño para esa unidad o grupo */
export async function revokeShare(id: string): Promise<void> {
  await call(encodeURIComponent(id), { method: 'DELETE' })
}

export const whatsappUrl = (text: string) => `https://wa.me/?text=${encodeURIComponent(text)}`

export const shareMessage = (name: string, url: string) =>
  `Seguí la ubicación de ${name} en tiempo real: ${url}`
