import { errorMessage } from '../errors'
import { ApiError } from '../types'

export interface RequestOptions {
  /** Mensajes en español sin nombrar al proveedor (la escritura y los permisos se deducen del pedido) */
  friendly?: boolean
}

// Pedido a Traccar. Usa rutas relativas (/api/...): en desarrollo las resuelve el proxy de Vite
// y en producción un reverse proxy en el mismo dominio. Solo lo usa el adaptador.
export async function request<T>(path: string, init: RequestInit = {}, opts: RequestOptions = {}): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase()
  const message = (status: number, fallback: string) =>
    opts.friendly
      ? errorMessage(status, { write: method !== 'GET' && method !== 'HEAD', permissions: path.startsWith('/api/permissions') })
      : fallback

  let res: Response
  try {
    res = await fetch(path, {
      credentials: 'include',
      ...init,
      headers: { Accept: 'application/json', ...init.headers },
    })
  } catch {
    throw new ApiError(0, 'network', message(0, 'No se pudo conectar con el servidor'))
  }

  if (res.status === 401) {
    const totp = res.headers.get('WWW-Authenticate')?.toUpperCase().includes('TOTP')
    throw new ApiError(401, totp ? 'totp_required' : 'unauthorized', message(401, 'Sesión no válida'))
  }
  if (res.status === 502 || res.status === 503 || res.status === 504) {
    throw new ApiError(res.status, 'unavailable', message(res.status, 'El servidor de rastreo no responde'))
  }
  if (!res.ok) {
    throw new ApiError(res.status, 'server', message(res.status, `Error del servidor (${res.status})`))
  }
  if (res.status === 204) return undefined as T

  const type = res.headers.get('Content-Type') ?? ''
  return (type.includes('json') ? res.json() : res.text()) as Promise<T>
}
