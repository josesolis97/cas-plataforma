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
