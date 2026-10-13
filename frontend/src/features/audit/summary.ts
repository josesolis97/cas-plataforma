import type { AuditAction } from '@/api'
import type { AuditVisit } from './visits'

export interface Count {
  label: string
  count: number
}

export interface VisitSummary {
  total: number
  mobile: number
  tablet: number
  desktop: number
  pwa: number
  browserMode: number
  topOs: Count[]
  topBrowsers: Count[]
}

/** Cuenta repeticiones y devuelve las `n` más frecuentes (empates por orden alfabético) */
export function topCounts(labels: (string | null)[], n: number): Count[] {
  const counts = new Map<string, number>()
  for (const l of labels) if (l) counts.set(l, (counts.get(l) ?? 0) + 1)
  return [...counts]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, n)
}

export function summarizeVisits(visits: AuditVisit[]): VisitSummary {
  const pwa = visits.filter((v) => v.standalone).length
  return {
    total: visits.length,
    mobile: visits.filter((v) => v.deviceType === 'mobile').length,
    tablet: visits.filter((v) => v.deviceType === 'tablet').length,
    desktop: visits.filter((v) => v.deviceType === 'desktop').length,
    pwa,
    browserMode: visits.length - pwa,
    topOs: topCounts(visits.map((v) => v.os), 3),
    topBrowsers: topCounts(visits.map((v) => v.browser), 3),
  }
}

/** Traccar registra como "denied" los intentos rechazados (credenciales o permisos) */
export const countDenied = (actions: AuditAction[]) => actions.filter((a) => a.actionType === 'denied').length

export interface AuditUser {
  id: number
  label: string
}

/** Usuarios que aparecen en las visitas o en las acciones, para el filtro */
export function collectUsers(visits: AuditVisit[], actions: AuditAction[]): AuditUser[] {
  const users = new Map<number, string>()
  for (const a of actions) if (a.userId && a.userEmail) users.set(a.userId, a.userEmail)
  for (const v of visits) users.set(v.userId, v.email || v.name || String(v.userId))
  return [...users]
    .map(([id, label]) => ({ id, label }))
    .sort((a, b) => a.label.localeCompare(b.label, 'es'))
}

export const deviceLabel = (v: Pick<AuditVisit, 'deviceType' | 'model'>) => {
  const type = { mobile: 'Móvil', tablet: 'Tablet', desktop: 'Escritorio', unknown: 'Desconocido' }[v.deviceType]
  return v.model ? `${type} · ${v.model}` : type
}

export const versioned = (name: string | null, version: string | null) =>
  name ? (version ? `${name} ${version}` : name) : '—'
