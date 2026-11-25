// Secciones de la barra, sin íconos para poder probar el reparto en vitest (los íconos se asocian en AppShell).

/**
 * Cantidad de ítems inline en teléfono: son los PRIMEROS de NAV_ITEMS (En vivo, Historial, Reportes).
 * Reordenar la lista cambia qué queda a la vista; navLayout.test.ts fija el resultado esperado.
 */
export const PHONE_INLINE = 3

/** Rutas de la barra: AppShell exige un ícono por cada una (Record<NavPath, …>) */
export type NavPath = '/' | '/history' | '/reports' | '/fleet' | '/trips' | '/shared' | '/expiries' | '/esperando' | '/audit'

export const NAV_ITEMS: { to: NavPath; label: string; group?: 'more'; adminOnly?: boolean; requires?: 'casTrips' }[] = [
  { to: '/', label: 'En vivo' },
  { to: '/history', label: 'Historial' },
  { to: '/reports', label: 'Reportes' },
  { to: '/fleet', label: 'Flota' },
  { to: '/trips', label: 'Viajes', requires: 'casTrips' },
  { to: '/shared', label: 'Compartidos', group: 'more' },
  { to: '/expiries', label: 'Vencimientos', group: 'more' },
  { to: '/esperando', label: 'Esperando', group: 'more' },
  { to: '/audit', label: 'Auditoría', group: 'more', adminOnly: true },
]
