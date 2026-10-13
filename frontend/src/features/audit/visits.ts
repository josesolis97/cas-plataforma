import { ApiError } from '@/api'

// Visitas registradas por el servicio cas-audit (el nginx de la app lo publica en /audit/).
// No pasa por el adaptador de Traccar: es un servicio propio.

export interface AuditVisit {
  id: number
  ts: string
  /** login: inició sesión; open: abrió la app con la sesión ya iniciada */
  kind: 'login' | 'open'
  userId: number
  email: string
  name: string
  ip: string | null
  country: string | null
  userAgent: string
  deviceType: 'mobile' | 'tablet' | 'desktop' | 'unknown'
  os: string | null
  osVersion: string | null
  browser: string | null
  browserVersion: string | null
  model: string | null
  /** true cuando se abrió como app instalada (PWA) */
  standalone: boolean
  screen: string | null
  language: string | null
  timezone: string | null
}

export async function fetchVisits(from: Date, to: Date): Promise<AuditVisit[]> {
  const q = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() })
  let res: Response
  try {
    res = await fetch(`/audit/visits?${q}`, { credentials: 'include', headers: { Accept: 'application/json' } })
  } catch {
    throw new ApiError(0, 'network', 'No se pudo conectar con el servicio de auditoría')
  }
  if (res.status === 401) throw new ApiError(401, 'unauthorized', 'Sesión no válida')
  if (res.status === 403) throw new ApiError(403, 'server', 'Solo los administradores pueden ver la auditoría')
  if (res.status === 502 || res.status === 503 || res.status === 504 || res.status === 404) {
    throw new ApiError(res.status, 'unavailable', 'El servicio de auditoría no responde')
  }
  if (!res.ok) throw new ApiError(res.status, 'server', `Error del servidor (${res.status})`)
  return (await res.json()) as AuditVisit[]
}
