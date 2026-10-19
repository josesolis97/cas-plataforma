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
