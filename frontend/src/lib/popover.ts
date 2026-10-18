// Decide si un evento externo cierra un menú desplegable (popover) (puro, sin DOM real).

const DIALOG = '[role="dialog"]'

type Target = { closest?: (selector: string) => unknown }
type MenuEvent = { type: string; key?: string; target?: unknown }

/**
 * Los diálogos se montan en un portal fuera del menú: un clic dentro de uno o Esc con uno abierto
 * no deben cerrar el menú (desmontaría el diálogo antes de que se confirme la acción).
 */
export function shouldCloseMenu(e: MenuEvent, menu: { contains: (t: never) => boolean } | null, dialogOpen: boolean) {
  if (e.type === 'keydown') return e.key === 'Escape' && !dialogOpen
  const target = e.target as Target | null
  if (menu?.contains(target as never)) return false
  return !target?.closest?.(DIALOG)
}
