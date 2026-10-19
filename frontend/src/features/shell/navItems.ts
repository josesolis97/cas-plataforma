// Secciones de la barra, sin íconos para poder probar el reparto en vitest (los íconos se asocian en AppShell).

/**
 * Cantidad de ítems inline en teléfono: son los PRIMEROS de NAV_ITEMS (En vivo, Historial, Reportes).
 * Reordenar la lista cambia qué queda a la vista; navLayout.test.ts fija el resultado esperado.
 */
export const PHONE_INLINE = 3

export const NAV_ITEMS = [
  { to: '/', label: 'En vivo' },
  { to: '/history', label: 'Historial' },
  { to: '/reports', label: 'Reportes' },
  { to: '/fleet', label: 'Flota' },
  { to: '/shared', label: 'Compartidos', group: 'more' as const },
  { to: '/audit', label: 'Auditoría', group: 'more' as const, adminOnly: true },
]
