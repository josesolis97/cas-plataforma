/**
 * Unidad abierta en el link compartido: la única que tenga el link o, si son varias,
 * la elegida (null si no hay elegida o ya no está entre las compartidas).
 */
export function shownUnitId(unitIds: readonly number[], selectedId: number | null): number | null {
  if (unitIds.length === 1) return unitIds[0]
  return selectedId !== null && unitIds.includes(selectedId) ? selectedId : null
}

/**
 * Cámara del link compartido: la unidad abierta queda centrada y se sigue mientras se mueve
 * (el follow de CameraController del mapa en vivo); sin unidad abierta se encuadra la flota.
 */
export function shareCamera<T extends { id: number }>(features: readonly T[], selectedId: number | null) {
  const selected = features.find((f) => f.id === selectedId) ?? null
  return { selected, follow: selected !== null }
}
