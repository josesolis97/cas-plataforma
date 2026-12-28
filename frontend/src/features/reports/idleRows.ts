import type { Cell } from 'write-excel-file/browser'
import type { Group } from '@/api'
import type { IdleEpisode } from '@/features/odometer/service'
import { dayjs } from '@/lib/format'
import { xlsxDate, xlsxDateTime, xlsxDuration, type XlsxSheet } from './excel'

// Reporte de ralentí: episodios de motor encendido sin moverse que calcula cas-odometer (sin red ni React).

/** Tope del período, en días (incluidos los dos extremos) */
export const IDLE_MAX_DAYS = 31

/** Opciones del mínimo de motor encendido para listar una parada, en minutos */
export const IDLE_MIN_OPTIONS = [1, 5, 10, 15, 30, 60] as const

const MIN = 60_000

/** Grupos con el control de ralentí activado, por nombre */
export const idleGroups = (groups: Group[]) =>
  groups.filter((g) => g.idleMinutes !== undefined).sort((a, b) => a.name.localeCompare(b.name, 'es'))

/** Mínimo inicial: el del grupo si está entre las opciones; si no, la opción más cercana por debajo (o 1) */
export function defaultMinMinutes(groupMinutes: number | undefined) {
  if (groupMinutes === undefined) return 10
  const below = IDLE_MIN_OPTIONS.filter((m) => m <= groupMinutes)
  return below.length ? below[below.length - 1] : IDLE_MIN_OPTIONS[0]
}

const ymd = (s: string) => (/^\d{4}-\d{2}-\d{2}$/.test(s) ? dayjs(s) : null)

/** Valida el período (días YYYY-MM-DD, extremos incluidos) */
export function idleRangeError(from: string, to: string): string | null {
  const f = ymd(from)
  const t = ymd(to)
  if (!f?.isValid() || !t?.isValid()) return 'Fechas no válidas.'
  if (t.isBefore(f, 'day')) return 'La fecha "hasta" no puede ser anterior a "desde".'
  if (t.diff(f, 'day') + 1 > IDLE_MAX_DAYS) return `El rango máximo es de ${IDLE_MAX_DAYS} días.`
  return null
}

/** Período por defecto: los últimos 7 días cerrados (hoy no se calcula) */
export const defaultIdleRange = (now = dayjs()) => ({
  from: now.subtract(7, 'day').format('YYYY-MM-DD'),
  to: now.subtract(1, 'day').format('YYYY-MM-DD'),
})

/** Episodios de al menos `minMinutes`, del más viejo al más nuevo */
export const idleEpisodes = (all: IdleEpisode[], minMinutes: number) =>
  all.filter((e) => e.durationMs >= minMinutes * MIN).sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))

/** Unidades del grupo y de sus subgrupos */
export function groupUnitIds(groupId: number, groups: Group[], units: { id: number; groupId: number | null }[]): number[] {
  const scope = new Set([groupId])
  const children = new Map<number, number[]>()
  for (const g of groups) if (g.parentId !== null) children.set(g.parentId, [...(children.get(g.parentId) ?? []), g.id])
  for (const pending = [groupId]; pending.length; ) {
    for (const c of children.get(pending.pop()!) ?? []) {
      if (!scope.has(c)) {
        scope.add(c)
        pending.push(c)
      }
    }
  }
  return units.filter((u) => u.groupId !== null && scope.has(u.groupId)).map((u) => u.id).sort((a, b) => a - b)
}

/** Vehículos a los que todavía les falta calcular algún día cerrado del período (historial cargándose) */
export const pendingDevices = (devices: { id: number; processedDays: number }[], closedDays: number) =>
  devices.filter((d) => d.processedDays < closedDays).length

/** Días cerrados hacia atrás que calcula cas-odometer (DEFAULT_IDLE_BACKFILL_DAYS); los anteriores que falten no se completan */
const BACKFILL_DAYS = 30

/** Aviso de días sin calcular, o null si no falta ninguno. Distingue lo que se completa a la noche de lo que ya no */
export function pendingNotice(pending: number, from: string, now = new Date()): string | null {
  if (pending === 0) return null
  const missing = `Faltan calcular días de este período en ${pending} ${pending === 1 ? 'vehículo' : 'vehículos'}.`
  const oldest = dayjs(now).startOf('day').subtract(BACKFILL_DAYS, 'day')
  if (!dayjs(from).isBefore(oldest)) return `${missing} Se completan durante la noche, mientras el grupo tenga activado el control.`
  return `${missing} Durante la noche se completan solo los días desde el ${oldest.format('DD/MM/YYYY')}; los anteriores que falten ya no se calculan.`
}

export interface IdleTotals {
  episodes: number
  idleMs: number
  units: number
}

export function idleTotals(episodes: IdleEpisode[]): IdleTotals {
  return {
    episodes: episodes.length,
    idleMs: episodes.reduce((t, e) => t + e.durationMs, 0),
    units: new Set(episodes.map((e) => e.deviceId)).size,
  }
}

export interface IdleDaily {
  /** Días del período, YYYY-MM-DD */
  dates: string[]
  /** Una fila por unidad con ralentí, ordenadas por más tiempo total */
  rows: { unitId: number; cells: number[]; total: number }[]
  /** Total por día y total general, en ms */
  totals: number[]
  total: number
}

/** Ralentí por unidad y día (el día local que guardó cas-odometer para cada episodio) */
export function idleDaily(episodes: IdleEpisode[], from: string, to: string): IdleDaily {
  const dates: string[] = []
  const last = dayjs(to)
  for (let d = dayjs(from); !d.isAfter(last, 'day'); d = d.add(1, 'day')) dates.push(d.format('YYYY-MM-DD'))
  const index = new Map(dates.map((d, i) => [d, i]))
  const byUnit = new Map<number, number[]>()
  for (const e of episodes) {
    const i = index.get(e.date)
    if (i === undefined) continue
    const cells = byUnit.get(e.deviceId) ?? dates.map(() => 0)
    cells[i] += e.durationMs
    byUnit.set(e.deviceId, cells)
  }
  const rows = [...byUnit]
    .map(([unitId, cells]) => ({ unitId, cells, total: cells.reduce((a, b) => a + b, 0) }))
    .sort((a, b) => b.total - a.total || a.unitId - b.unitId)
  const totals = dates.map((_, i) => rows.reduce((t, r) => t + r.cells[i], 0))
  return { dates, rows, totals, total: totals.reduce((a, b) => a + b, 0) }
}

/** Duración corta para tablas: "0:45", "2:05" (horas:minutos, redondeado al minuto) */
export function formatHm(ms: number) {
  const totalMin = Math.round(ms / MIN)
  return `${Math.floor(totalMin / 60)}:${String(totalMin % 60).padStart(2, '0')}`
}

/** Encabezado de un día en la tabla por día: "26/12" */
export const dayHeader = (day: string) => dayjs(day).format('DD/MM')

/** Coordenadas del episodio, para mostrar y para el enlace al mapa */
export const placeText = (e: IdleEpisode) => `${e.lat.toFixed(5)}, ${e.lng.toFixed(5)}`

export const mapsUrl = (e: IdleEpisode) => `https://www.google.com/maps?q=${e.lat},${e.lng}`

/** Hojas del Excel: los episodios y la tabla por día (con los tiempos como duración de Excel, sumables) */
export function idleSheets(episodes: IdleEpisode[], daily: IdleDaily, unitName: (id: number) => string): XlsxSheet[] {
  const list: XlsxSheet = {
    name: 'Episodios',
    columns: [
      { header: 'Unidad', width: 22 },
      { header: 'Inicio', width: 20 },
      { header: 'Fin', width: 20 },
      { header: 'Motor encendido sin moverse', width: 16 },
      { header: 'Latitud', width: 11 },
      { header: 'Longitud', width: 11 },
    ],
    rows: episodes.map((e): Cell[] => [
      { value: unitName(e.deviceId) },
      xlsxDateTime(e.startedAt),
      xlsxDateTime(e.endedAt),
      xlsxDuration(e.durationMs),
      { value: e.lat, type: Number, format: '0.00000' },
      { value: e.lng, type: Number, format: '0.00000' },
    ]),
  }
  const byDay: XlsxSheet = {
    name: 'Por día',
    columns: [{ header: 'Día', width: 12 }, ...daily.rows.map((r) => ({ header: unitName(r.unitId), width: 14 })), { header: 'Total', width: 12 }],
    rows: [
      ...daily.dates.map((d, i): Cell[] => [
        xlsxDate(d),
        ...daily.rows.map((r) => xlsxDuration(r.cells[i], '[h]:mm')),
        xlsxDuration(daily.totals[i], '[h]:mm'),
      ]),
      [{ value: 'Total', fontWeight: 'bold' }, ...daily.rows.map((r) => xlsxDuration(r.total, '[h]:mm')), xlsxDuration(daily.total, '[h]:mm')],
    ],
  }
  return [list, byDay]
}
