// Reparte los ítems de la barra entre los visibles siempre y el desplegable "Más" (puro).

interface NavEntry {
  to: string
  group?: 'more'
  adminOnly?: boolean
}

/** Misma regla que NavLink: "/" es exacto; el resto también activa en rutas anidadas */
export function isGroupActive(pathname: string, paths: string[]) {
  return paths.some((p) => (p === '/' ? pathname === '/' : pathname === p || pathname.startsWith(`${p}/`)))
}

/** Con un solo ítem agrupado visible no hay "Más": ese ítem queda inline */
export function navLayout<T extends NavEntry>(items: T[], isAdmin: boolean) {
  const visible = items.filter((i) => isAdmin || !i.adminOnly)
  const grouped = visible.filter((i) => i.group === 'more')
  if (grouped.length < 2) return { inline: visible, more: [] as T[] }
  return { inline: visible.filter((i) => i.group !== 'more'), more: grouped }
}
