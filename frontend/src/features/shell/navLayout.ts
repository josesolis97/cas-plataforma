// Reparte los ítems de la barra entre los visibles siempre y el desplegable "Más" (puro).

interface NavEntry {
  to: string
  group?: 'more'
  adminOnly?: boolean
  /** Capability the user must have, independently of being admin */
  requires?: 'casTrips'
}

export interface NavCapabilities {
  isAdmin: boolean
  casTrips: boolean
}

/**
 * ¿El ítem `to` está activo en `pathname`? "/" (En vivo) cubre también /units/:id, que es la misma página en vivo
 * con una unidad abierta; el resto activa en la ruta exacta o en sus rutas anidadas.
 */
export function isNavActive(to: string, pathname: string) {
  if (to === '/') return pathname === '/' || pathname.startsWith('/units/')
  return pathname === to || pathname.startsWith(`${to}/`)
}

export function isGroupActive(pathname: string, paths: string[]) {
  return paths.some((p) => isNavActive(p, pathname))
}

/** Con un solo ítem agrupado visible no hay "Más": ese ítem queda inline */
export function navLayout<T extends NavEntry>(items: T[], { isAdmin, casTrips }: NavCapabilities) {
  // `requires` is checked on its own: an admin without the flag does not see the item
  const visible = items.filter((i) => (isAdmin || !i.adminOnly) && (i.requires !== 'casTrips' || casTrips))
  const grouped = visible.filter((i) => i.group === 'more')
  if (grouped.length < 2) return { inline: visible, more: [] as T[] }
  return { inline: visible.filter((i) => i.group !== 'more'), more: grouped }
}

/** En teléfono solo caben los primeros `max` ítems inline; el resto pasa al desplegable "Más" */
export function splitForPhone<T>(inline: T[], max: number) {
  return { pinned: inline.slice(0, max), spill: inline.slice(max) }
}
