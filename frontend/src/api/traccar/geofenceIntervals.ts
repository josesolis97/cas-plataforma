import type { GeofenceIntervalScope } from '../types'

/** Unidades por pedido: el reporte las recibe en la URL */
export const GEOFENCE_INTERVALS_CHUNK = 50

/**
 * Query strings de /api/reports/geofences. Un grupo va en un solo pedido (groupId); unidades sueltas se
 * reparten en tandas. Sin unidades no hay pedidos: el reporte exige al menos un deviceId o groupId.
 */
export function geofenceIntervalQueries(
  scope: GeofenceIntervalScope,
  from: Date,
  to: Date,
  geofenceId?: number,
): string[] {
  const base = () => {
    const q = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() })
    if (geofenceId !== undefined) q.append('geofenceId', String(geofenceId))
    return q
  }
  if ('groupId' in scope) {
    const q = base()
    q.append('groupId', String(scope.groupId))
    return [q.toString()]
  }
  const queries: string[] = []
  for (let i = 0; i < scope.unitIds.length; i += GEOFENCE_INTERVALS_CHUNK) {
    const q = base()
    scope.unitIds.slice(i, i + GEOFENCE_INTERVALS_CHUNK).forEach((id) => q.append('deviceId', String(id)))
    queries.push(q.toString())
  }
  return queries
}
