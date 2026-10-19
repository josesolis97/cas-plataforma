import { fold } from '@/lib/search'

export interface ComboOption {
  value: string
  label: string
  /** Texto extra por el que también se encuentra la opción (p. ej. el nombre de su grupo) */
  keywords?: string
  /** Se muestra pero no se puede elegir ni se llega con el teclado */
  disabled?: boolean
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

const GAP = 4
const EDGE = 12
const MIN_WIDTH = 256
const MIN_HEIGHT = 120

interface Rect {
  top: number
  bottom: number
  left: number
  width: number
}

export interface PanelRect {
  side: 'bottom' | 'top'
  top?: number
  bottom?: number
  left: number
  width: number
  maxHeight: number
}

/**
 * Posición `fixed` del panel respecto de la ventana: abajo del botón o, si arriba hay más lugar, flip hacia arriba.
 * El ancho nunca es menor a 256px (salvo que la ventana sea más angosta) y el panel no se sale por los costados.
 */
export function panelRect(trigger: Rect, viewport: { width: number; height: number }, desired: number): PanelRect {
  const width = Math.min(Math.max(trigger.width, MIN_WIDTH), Math.max(0, viewport.width - EDGE * 2))
  const left = Math.max(EDGE, Math.min(trigger.left, viewport.width - width - EDGE))
  const below = viewport.height - trigger.bottom - GAP - EDGE
  const above = trigger.top - GAP - EDGE
  const side = below >= desired || below >= above ? ('bottom' as const) : ('top' as const)
  const maxHeight = Math.max(MIN_HEIGHT, Math.min(desired, side === 'bottom' ? below : above))
  return side === 'bottom'
    ? { side, top: trigger.bottom + GAP, left, width, maxHeight }
    : { side, bottom: viewport.height - trigger.top + GAP, left, width, maxHeight }
}

/** Un valor que no está entre las opciones cuenta como vacío (el input requerido bloquea el envío) */
export function effectiveValue(value: string, groups: OptionGroup[]): string {
  return groups.some((g) => g.options.some((o) => o.value === value)) ? value : ''
}

/** Opciones elegibles en orden, sin las deshabilitadas: es la lista que recorre el teclado */
export function selectableOptions(groups: OptionGroup[]): ComboOption[] {
  return groups.flatMap((g) => g.options).filter((o) => !o.disabled)
}
