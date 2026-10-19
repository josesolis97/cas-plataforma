/** Anchos de corte de Tailwind (md y lg); deben coincidir con las clases de LivePage */
export const MD = 768
export const LG = 1024

const LIST_INSET = 360
const PANEL_INSET = 420
/** Fracción del alto que ocupa la hoja de la unidad en móvil */
const SHEET_RATIO = 0.55

/**
 * La lista de unidades va fija a la izquierda desde md, salvo en tablet (md-lg) con una unidad
 * abierta: ahí lista (340) + panel (400) taparían el mapa y la lista pasa a ser un cajón.
 */
export function listDocked(width: number, hasPanel: boolean): boolean {
  return width >= LG || (width >= MD && !hasPanel)
}

/** Espacio que ocupan los paneles flotantes sobre el mapa, para encuadrar la cámara */
export function overlayInsets(width: number, height: number, hasPanel: boolean) {
  if (width < MD) return { top: 0, left: 0, right: 0, bottom: hasPanel ? Math.round(height * SHEET_RATIO) : 0 }
  return {
    top: 0,
    bottom: 0,
    left: listDocked(width, hasPanel) ? LIST_INSET : 0,
    right: hasPanel ? PANEL_INSET : 0,
  }
}

type Insets = ReturnType<typeof overlayInsets>

/** MapLibre devuelve el padding con lados opcionales: un lado ausente vale 0 */
export const sameInsets = (a: Partial<Insets>, b: Partial<Insets>) =>
  (['top', 'left', 'right', 'bottom'] as const).every((k) => (a[k] ?? 0) === (b[k] ?? 0))

/**
 * Esc cierra el cajón solo si ninguna capa interna (menú, diálogo, panel flotante) lo consumió:
 * esas capas llaman a preventDefault, y un diálogo o panel abierto también lo frena.
 */
export function shouldCloseDrawer(e: { key: string; defaultPrevented: boolean }, floatingOpen: boolean) {
  return e.key === 'Escape' && !e.defaultPrevented && !floatingOpen
}

/** El foco pasa al panel solo si lo abrió la unidad que se eligió en la lista (y no otra selección posterior) */
export const shouldFocusPanel = (armedId: number | null, panelUnitId: number | undefined) =>
  armedId !== null && armedId === panelUnitId
