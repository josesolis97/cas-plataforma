import { driverSelection, HIDDEN_DRIVER_LABEL } from '@/features/drivers/driverRules'

type Input = {
  groupId: number | null | undefined
  /** Ruta completa por id de grupo; undefined mientras carga */
  names: Map<number, string> | undefined
  /** Ids vinculados a la unidad; undefined mientras carga */
  linkedIds: number[] | undefined
  /** Conductores que el usuario puede ver; undefined mientras carga */
  visibleDrivers: { id: number; name: string }[] | undefined
}

/** Texto de la línea Grupo · Conductor del panel; null en una parte significa que todavía carga */
export function fleetLine({ groupId, names, linkedIds, visibleDrivers }: Input): { group: string | null; driver: string | null } {
  const group = !groupId ? 'Sin grupo' : names ? (names.get(groupId) ?? 'Sin grupo') : null
  if (!linkedIds || !visibleDrivers) return { group, driver: null }
  const sel = driverSelection(linkedIds, visibleDrivers.map((d) => d.id))
  if (sel.kind === 'hidden') return { group, driver: HIDDEN_DRIVER_LABEL }
  if (sel.kind === 'none') return { group, driver: 'Sin conductor' }
  return { group, driver: visibleDrivers.find((d) => d.id === sel.id)?.name ?? 'Sin conductor' }
}
