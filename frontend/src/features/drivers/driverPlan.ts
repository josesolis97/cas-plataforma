/**
 * Pasos para dejar a lo sumo un conductor en una unidad. Solo actúa sobre los ids recibidos
 * (los conductores visibles para el usuario). Idempotente: si ya está como se pide, no hace nada.
 */
export function planDriverChange(linked: number[], target: number | null): { unlink: number[]; link: number | null } {
  return {
    unlink: linked.filter((id) => id !== target),
    link: target !== null && !linked.includes(target) ? target : null,
  }
}
