/**
 * Pasos para dejar a lo sumo un conductor en una unidad. Solo actúa sobre los ids recibidos
 * (los conductores visibles para el usuario). Idempotente: si ya está como se pide, no hace nada.
 */
export function planDriverChange(linked: number[], target: number | null): { unlink: number[]; link: number | null } {
  const ids = [...new Set(linked)] // un vínculo duplicado no se desvincula dos veces
  return {
    unlink: ids.filter((id) => id !== target),
    link: target !== null && !ids.includes(target) ? target : null,
  }
}
