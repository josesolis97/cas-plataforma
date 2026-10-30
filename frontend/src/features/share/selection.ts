/** Elección del visitante: 'auto' hasta que elige o cierra, 'none' tras cerrar el panel, o la unidad elegida */
export type ShareSelection = number | 'auto' | 'none'

/**
 * Unidad abierta en el link compartido: la elegida si sigue compartida; si no, la única que tenga
 * el link salvo que el visitante haya cerrado el panel (null si no hay ninguna abierta).
 */
export function shownUnitId(unitIds: readonly number[], selection: ShareSelection): number | null {
  if (typeof selection === 'number' && unitIds.includes(selection)) return selection
  return selection !== 'none' && unitIds.length === 1 ? unitIds[0] : null
}

/**
 * Cámara del link compartido: la unidad abierta queda centrada y se sigue mientras se mueve
 * (el follow de CameraController del mapa en vivo); sin unidad abierta se encuadra la flota.
 */
export function shareCamera<T extends { id: number }>(features: readonly T[], selectedId: number | null) {
  const selected = features.find((f) => f.id === selectedId) ?? null
  return { selected, follow: selected !== null }
}
