import type { Driver } from '@/api'
import { NAME_MAX } from '@/lib/names'

export const deleteDriverCopy = (name: string) =>
  `¿Eliminar al conductor «${name}»? Se quitará para todos los usuarios y de todos los vehículos a los que esté asignado.`

export const SHARED_HINT = 'Los conductores pueden compartirse con otros usuarios. Acá solo ves los que tenés habilitados.'

export const HIDDEN_DRIVER_LABEL = 'Conductor asignado por otro usuario'

export type DriverSelection = { kind: 'none' } | { kind: 'visible'; id: number } | { kind: 'hidden' }

/**
 * Driver shown for a vehicle: the lowest linked id among the ones the user can see (legacy multi-link).
 * Links exist but none is visible when another user assigned the driver.
 */
export function driverSelection(linkedIds: number[], visibleIds: number[]): DriverSelection {
  if (!linkedIds.length) return { kind: 'none' }
  const visible = linkedIds.filter((id) => visibleIds.includes(id))
  return visible.length ? { kind: 'visible', id: Math.min(...visible) } : { kind: 'hidden' }
}

/** Value of the driver select to a driver id; the empty option means "Sin conductor" */
export const parseDriverChoice = (value: string): number | null => (value ? Number(value) : null)

/** Error text for a driver name, or null when it is valid; `selfId` excludes the driver being renamed */
export function validateDriverName(name: string, drivers: Driver[], selfId?: number): string | null {
  const clean = name.trim()
  if (!clean) return 'Ingresá un nombre para el conductor.'
  if (clean.length > NAME_MAX) return `El nombre admite hasta ${NAME_MAX} caracteres.`
  const taken = drivers.some((x) => x.id !== selfId && x.name.trim().toLowerCase() === clean.toLowerCase())
  return taken ? 'Ya existe un conductor con ese nombre.' : null
}

/** Drivers ordered by name; returns a new array */
export const sortDrivers = (drivers: Driver[]) => [...drivers].sort((a, b) => a.name.localeCompare(b.name, 'es'))

/** Options of the vehicle driver select: "Sin conductor" first, then drivers by name */
export const driverOptions = (drivers: Driver[]) => [
  { value: '', label: 'Sin conductor' },
  ...sortDrivers(drivers).map((x) => ({ value: String(x.id), label: x.name })),
]

/** Query keys that go stale when the driver of a vehicle changes */
export const afterDriverChangeInvalidations = (unitId: number) => [['drivers'], ['unit-drivers', unitId]] as const

/** A deleted driver disappears from the list and from every vehicle it was linked to */
export const afterDriverDeleteInvalidations = () => [['drivers'], ['unit-drivers']] as const
