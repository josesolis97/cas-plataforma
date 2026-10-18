export interface GroupedUnit {
  id: number
  groupId: number | null
}

export interface GroupAssignmentPlan {
  move: { unitId: number; from: number | null }[]
  clear: number[]
}

/** Diff de una asignación de vehículos a un grupo: mover los tildados que están en otro lado, vaciar los destildados que estaban acá */
export function planGroupAssignment(units: GroupedUnit[], groupId: number, selectedIds: Iterable<number>): GroupAssignmentPlan {
  const selected = new Set(selectedIds)
  const plan: GroupAssignmentPlan = { move: [], clear: [] }
  for (const u of units) {
    if (selected.has(u.id) && u.groupId !== groupId) plan.move.push({ unitId: u.id, from: u.groupId })
    else if (!selected.has(u.id) && u.groupId === groupId) plan.clear.push(u.id)
  }
  return plan
}

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()

/** Búsqueda por nombre sin distinguir tildes ni mayúsculas; una consulta vacía devuelve todo */
export function filterUnits<T extends { name: string }>(units: T[], query: string): T[] {
  const q = fold(query)
  return q ? units.filter((u) => fold(u.name).includes(q)) : units
}

/** Marca de "el vehículo tiene conductores que este usuario no ve" dentro del mapa de conductores actuales */
export const HIDDEN_DRIVER = -1

export interface DriverAssignmentPlan {
  link: { unitId: number; replaces?: number }[]
  unlink: number[]
}

/**
 * Diff de una asignación de vehículos a un conductor. `unitDrivers` es el conductor actual de cada vehículo ya leído
 * (null: sin conductor); los vehículos que no figuran todavía no se tocan. Un vehículo tiene un solo conductor:
 * tildar uno que tiene otro lo reemplaza. Un vehículo con conductores ocultos (HIDDEN_DRIVER) no se toca nunca:
 * no se pueden desvincular y quedaría con dos.
 */
export function planDriverAssignment(unitDrivers: Map<number, number | null>, driverId: number, selectedIds: Iterable<number>): DriverAssignmentPlan {
  const selected = new Set(selectedIds)
  const plan: DriverAssignmentPlan = { link: [], unlink: [] }
  for (const [unitId, current] of unitDrivers) {
    if (current === HIDDEN_DRIVER) continue
    if (selected.has(unitId) && current !== driverId) plan.link.push(current === null ? { unitId } : { unitId, replaces: current })
    else if (!selected.has(unitId) && current === driverId) plan.unlink.push(unitId)
  }
  return plan
}
