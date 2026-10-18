import type { UnitEvent } from '@/api'
import { dayjs } from '@/lib/format'

/** Ventana de la consulta y del enlace "Ver todo" */
export const EVENTS_WINDOW_HOURS = 24

/** Los más recientes primero, sin los tipos excluidos y recortados al límite */
export function lastEvents(events: UnitEvent[], { limit, exclude }: { limit: number; exclude: string[] }): UnitEvent[] {
  return events
    .filter((e) => !exclude.includes(e.type))
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time))
    .slice(0, limit)
}

/** Redondea hacia abajo al minuto para que la query key sea estable entre renders */
export const floorToMinute = (d: Date) => new Date(Math.floor(d.getTime() / 60_000) * 60_000)

/** Ventana de 24 h que termina en `now` (redondeado al minuto) */
export function windowAt(now: Date): { from: Date; to: Date } {
  const to = floorToMinute(now)
  return { from: new Date(to.getTime() - EVENTS_WINDOW_HOURS * 3_600_000), to }
}

/** Enlace al historial con el mismo formato que parsea HistoryPage (YYYY-MM-DDTHH:mm) */
export function historyUrl(unitId: number, from: Date, to: Date): string {
  const fmt = 'YYYY-MM-DDTHH:mm'
  const q = new URLSearchParams({ unit: String(unitId), from: dayjs(from).format(fmt), to: dayjs(to).format(fmt) })
  return `/history?${q}`
}
