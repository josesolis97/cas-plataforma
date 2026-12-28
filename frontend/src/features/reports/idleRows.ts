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

export const mapsUrl = (e: IdleEpisode) => `https://www.google.com/maps?q=${e.lat},${e.lng}`

/** Ralentí de un vehículo en un día */
export interface IdleDay {
  /** YYYY-MM-DD */
  date: string
  unitId: number
  count: number
  totalMs: number
  /** El episodio más largo del día: su lugar es el que se muestra */
  longest: IdleEpisode
}

/** Una fila por vehículo y día con ralentí: el día más nuevo primero y, dentro del día, el que más tiempo sumó */
export function idleByDay(episodes: IdleEpisode[]): IdleDay[] {
  const days = new Map<string, IdleDay>()
  for (const e of episodes) {
    const key = `${e.date}|${e.deviceId}`
    const d = days.get(key)
    if (!d) {
      days.set(key, { date: e.date, unitId: e.deviceId, count: 1, totalMs: e.durationMs, longest: e })
      continue
    }
    d.count++
    d.totalMs += e.durationMs
    if (e.durationMs > d.longest.durationMs) d.longest = e
  }
  return [...days.values()].sort((a, b) => b.date.localeCompare(a.date) || b.totalMs - a.totalMs || a.unitId - b.unitId)
}

/** Día para leer: "Sáb 26/12" */
export function dayLabel(day: string) {
  const text = dayjs(day).format('ddd DD/MM').replace('.', '')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** Horario del episodio: "08:12 a 09:40" (nunca cruza la medianoche: cas-odometer lo parte por día) */
export const hoursText = (e: IdleEpisode) => `${dayjs(e.startedAt).format('HH:mm')} a ${dayjs(e.endedAt).format('HH:mm')}`

/** Texto del Excel cuando no se encontró la dirección */
export const NO_ADDRESS = 'Sin dirección'

/** Hojas del Excel: los episodios, el detalle por día y la tabla de vehículos por día (duraciones sumables) */
export function idleSheets(
  episodes: IdleEpisode[],
  daily: IdleDaily,
  unitName: (id: number) => string,
  addressOf: (e: IdleEpisode) => string | null,
): XlsxSheet[] {
  const place = (e: IdleEpisode): Cell => ({ value: addressOf(e) ?? NO_ADDRESS })
  const list: XlsxSheet = {
    name: 'Episodios',
    columns: [
      { header: 'Vehículo', width: 22 },
      { header: 'Inicio', width: 20 },
      { header: 'Fin', width: 20 },
      { header: 'Tiempo en ralentí', width: 18 },
      { header: 'Dirección', width: 60 },
    ],
    rows: episodes.map((e): Cell[] => [
      { value: unitName(e.deviceId) },
      xlsxDateTime(e.startedAt),
      xlsxDateTime(e.endedAt),
      xlsxDuration(e.durationMs),
      place(e),
    ]),
  }
  const byDay: XlsxSheet = {
    name: 'Por día',
    columns: [
      { header: 'Día', width: 12 },
      { header: 'Vehículo', width: 22 },
      { header: 'Veces', width: 8 },
      { header: 'Tiempo total', width: 14 },
      { header: 'El más largo', width: 14 },
      { header: 'Dirección del más largo', width: 60 },
    ],
    rows: idleByDay(episodes).map((d): Cell[] => [
      xlsxDate(d.date),
      { value: unitName(d.unitId) },
      { value: d.count, type: Number },
      xlsxDuration(d.totalMs),
      xlsxDuration(d.longest.durationMs),
      place(d.longest),
    ]),
  }
  const summary: XlsxSheet = {
    name: 'Resumen',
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
  return [list, byDay, summary]
}
