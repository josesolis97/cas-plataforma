import { useEffect } from 'react'

// Decide si un evento externo cierra un menú desplegable (popover) (puro, sin DOM real).

// Diálogos y paneles flotantes (p. ej. el de Combobox) viven en un portal fuera del menú
const FLOATING = '[role="dialog"],[data-floating-panel]'

type Target = { closest?: (selector: string) => unknown }
type MenuEvent = { type: string; key?: string; target?: unknown }

/**
 * Los diálogos y paneles flotantes se montan en un portal fuera del menú: un clic dentro de uno o Esc con uno abierto
 * no deben cerrar el menú (desmontaría el diálogo antes de que se confirme la acción).
 */
export function shouldCloseMenu(e: MenuEvent, menu: { contains: (t: never) => boolean } | null, dialogOpen: boolean) {
  if (e.type === 'keydown') return e.key === 'Escape' && !dialogOpen
  const target = e.target as Target | null
  if (menu?.contains(target as never)) return false
  return !target?.closest?.(FLOATING)
}

/** Evento global: un popover avisa que se abrió para que los demás se cierren */
export const POPOVER_OPEN_EVENT = 'popover-open'

/** Un popover abierto cede cuando se abre otro distinto */
export function shouldYieldTo(ownId: string, openedId: string) {
  return ownId !== openedId
}

/** Anuncia la apertura y se cierra cuando otro popover se abre */
export function useExclusiveOpen(id: string, open: boolean, close: () => void) {
  useEffect(() => {
    if (open) window.dispatchEvent(new CustomEvent(POPOVER_OPEN_EVENT, { detail: id }))
  }, [open, id])
  useEffect(() => {
    if (!open) return
    const onOther = (e: Event) => {
      if (shouldYieldTo(id, (e as CustomEvent<string>).detail)) close()
    }
    window.addEventListener(POPOVER_OPEN_EVENT, onOther)
    return () => window.removeEventListener(POPOVER_OPEN_EVENT, onOther)
  }, [open, id, close])
}
