import { fold } from '@/lib/search'

export interface ComboOption {
  value: string
  label: string
  /** Texto extra por el que también se encuentra la opción (p. ej. el nombre de su grupo) */
  keywords?: string
}

export interface OptionGroup {
  /** Sin etiqueta, las opciones van sueltas, sin encabezado */
  label?: string
  options: ComboOption[]
}

/** Deja las opciones que coinciden con la búsqueda (sin tildes ni mayúsculas) y descarta los grupos que quedan vacíos */
export function filterOptions(groups: OptionGroup[], query: string): OptionGroup[] {
  const q = fold(query)
  if (!q) return groups
  return groups
    .map((g) => ({ ...g, options: g.options.filter((o) => fold(`${o.label} ${o.keywords ?? ''}`).includes(q)) }))
    .filter((g) => g.options.length > 0)
}

/** Nuevo índice activo en la lista plana de opciones (los encabezados no cuentan); se frena en los bordes */
export function moveActive(count: number, active: number, key: string): number {
  if (count === 0) return -1
  const last = count - 1
  if (key === 'Home') return 0
  if (key === 'End') return last
  if (key === 'ArrowDown') return active < 0 ? 0 : Math.min(active + 1, last)
  if (key === 'ArrowUp') return active < 0 ? last : Math.max(active - 1, 0)
  return active
}

/** Abre hacia abajo si entra o si abajo hay más lugar que arriba; la altura nunca supera el espacio disponible */
export function placement(spaceBelow: number, spaceAbove: number, desired: number) {
  const side = spaceBelow >= desired || spaceBelow >= spaceAbove ? ('bottom' as const) : ('top' as const)
  return { side, maxHeight: Math.min(desired, side === 'bottom' ? spaceBelow : spaceAbove) }
}
