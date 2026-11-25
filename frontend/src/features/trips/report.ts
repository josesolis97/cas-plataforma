import { dayjs, formatCoords, formatDuration } from '@/lib/format'
import { arrivalText, departureText, dwellText, stopTempText } from './format'
import type { Remito, Trip } from './service'
import { LEGACY_STOPS_TEXT, readStops, type StopSnapshot } from './snapshot'
import { stopStatusMeta, TRIP_VERDICT_META, tripVerdictMeta, type Meta } from './status'

// View model of the printable trip report. Everything comes from the frozen snapshot stored at close: nothing is
// recomputed here and nothing is fetched from Traccar. The report is an internal traceability record, not a fiscal document.

export const REPORT_TITLE = 'Reporte de viaje'
export const REPORT_DISCLAIMER = 'Registro interno de trazabilidad (no es un documento fiscal)'
export const REPORT_UNAVAILABLE_TEXT = 'El reporte está disponible al cerrar el viaje'
export const KM_INCONSISTENT_TEXT = 'Distancia no disponible: datos de odómetro inconsistentes'
export const CONSTANT_READING_TEXT = 'Lectura constante: verificar sensor'
export const NO_RANGE_TEXT = 'Sin rango'

const REJECT_LABELS: Record<string, string> = {
  missing: 'sin dato',
  non_numeric: 'no numérica',
  all_zero: 'todo en cero',
  sentinel: 'valor centinela',
  zero: 'cero',
  out_of_range: 'fuera de rango',
}

export interface ReportStop {
  order: number
  name: string
  status: Meta
  outOfSequence: boolean
  /** Only for visited stops; null otherwise */
  arrival: string | null
  departure: string | null
  dwell: string | null
  temp: string
}

export type ReportStops =
  | { legacy: true; text: string }
  | { legacy: false; partial: boolean; minDwell: string; items: ReportStop[] }

export interface ReportLine {
  product: string
  quantity: string
  unit: string | null
  lot: string | null
  range: string
  /** Cold-chain result of this line; null when it has no temperature range */
  result: Meta | null
  outOfRange: string | null
}

export interface ReportRemito {
  number: string
  customer: string
  destination: string | null
  /** The planned stop it is delivered at, with that stop's window from the snapshot */
  stop: { name: string; arrival: string | null; departure: string | null; status: string | null } | null
  lines: ReportLine[]
  files: string[]
}

export interface ReportColdChain {
  verdict: Meta
  coverage: string
  min: string
  max: string
  avg: string
  gaps: string
  constantNote: string | null
  rejected: string
}

export interface Report {
  title: string
  disclaimer: string
  header: { unit: string; tripId: number; openedAt: string; closedAt: string; openedBy: string; closedBy: string; notes: string | null }
  summary: { km: string; kmNote: string | null; start: string; end: string; duration: string }
  /** null when the snapshot has no readable summary */
  coldChain: ReportColdChain | null
  stops: ReportStops
  remitos: ReportRemito[]
  footer: { generatedAt: string; snapshotVersion: string }
}

export type ReportResult = { kind: 'unavailable'; text: string } | { kind: 'ready'; report: Report }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const when = (iso: string) => dayjs(iso).format('DD/MM/YYYY HH:mm')
const num = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 1 })
const temp = (v: unknown) => (isNum(v) ? `${num(v)} °C` : '—')
const user = (id: number | null) => (id === null ? '—' : `Usuario ${id}`)
const point = (p: unknown) => (isObject(p) && isNum(p.latitude) && isNum(p.longitude) ? formatCoords(p.latitude, p.longitude) : '—')

function coldChain(trip: Trip, summary: Record<string, unknown>): ReportColdChain | null {
  const t = summary.temp
  if (!isObject(t)) return null
  const rejected = isObject(t.rejected) ? Object.entries(t.rejected).filter((e): e is [string, number] => isNum(e[1]) && e[1] > 0) : []
  const total = rejected.reduce((s, [, n]) => s + n, 0)
  return {
    verdict: tripVerdictMeta(trip.verdict),
    coverage: isNum(t.coverage) ? `${Math.round(t.coverage * 100)} %` : '—',
    min: temp(t.min),
    max: temp(t.max),
    avg: temp(t.avg),
    gaps: isNum(t.gapMinutes) ? `${num(t.gapMinutes)} min sin lectura` : '—',
    constantNote: t.constantReading === true ? CONSTANT_READING_TEXT : null,
    rejected:
      total === 0
        ? 'Sin lecturas descartadas'
        : `${total} ${total === 1 ? 'lectura descartada' : 'lecturas descartadas'}: ${rejected.map(([r, n]) => `${REJECT_LABELS[r] ?? r} ${n}`).join(', ')}`,
  }
}

function stopRow(s: StopSnapshot): ReportStop {
  const seen = s.status === 'visited'
  return {
    order: s.position + 1,
    name: s.name,
    status: stopStatusMeta(s.status),
    outOfSequence: s.outOfSequence,
    arrival: seen ? arrivalText(s.firstArrival, s.arrivalClipped) : null,
    departure: seen ? departureText(s.lastDeparture, s.departureClipped) : null,
    dwell: seen ? `${dwellText(s.totalDwellMinutes)} · ${s.visitCount} ${s.visitCount === 1 ? 'visita' : 'visitas'}` : null,
    temp: stopTempText(s.temp),
  }
}

function lineResults(snapshot: unknown): Map<number, { verdict: string; minutesOutOfRange: number | null }> {
  const out = new Map<number, { verdict: string; minutesOutOfRange: number | null }>()
  if (!isObject(snapshot) || !Array.isArray(snapshot.lines)) return out
  for (const l of snapshot.lines) {
    if (isObject(l) && isNum(l.lineId) && typeof l.verdict === 'string') out.set(l.lineId, { verdict: l.verdict, minutesOutOfRange: isNum(l.minutesOutOfRange) ? l.minutesOutOfRange : null })
  }
  return out
}

function remitoRow(r: Remito, trip: Trip, stops: StopSnapshot[], results: ReturnType<typeof lineResults>): ReportRemito {
  const item = r.stopId === null ? undefined : stops.find((s) => s.stopId === r.stopId)
  const planned = r.stopId === null ? undefined : trip.stops.find((s) => s.id === r.stopId)
  const name = item?.name ?? planned?.name
  const seen = item?.status === 'visited'
  return {
    number: r.number,
    customer: r.customer,
    destination: r.destination,
    stop:
      name === undefined
        ? null
        : {
            name,
            arrival: item && seen ? arrivalText(item.firstArrival, item.arrivalClipped) : null,
            departure: item && seen ? departureText(item.lastDeparture, item.departureClipped) : null,
            status: item ? stopStatusMeta(item.status).label : null,
          },
    lines: [...r.lines]
      .sort((a, b) => a.position - b.position)
      .map((l) => {
        const res = results.get(l.id)
        const meta = res ? (TRIP_VERDICT_META as Record<string, Meta | undefined>)[res.verdict] : undefined
        return {
          product: l.product,
          quantity: num(l.quantity),
          unit: l.unit,
          lot: l.lot,
          range: l.tempMin !== null && l.tempMax !== null ? `${num(l.tempMin)} °C a ${num(l.tempMax)} °C` : NO_RANGE_TEXT,
          result: meta ?? null,
          outOfRange: res && res.minutesOutOfRange !== null && meta ? `${num(res.minutesOutOfRange)} min fuera de rango` : null,
        }
      }),
    files: r.files.map((f) => f.name),
  }
}

/** Builds the report of a closed trip. `now` is only the generation stamp of the footer. */
export function buildReport(trip: Trip, ctx: { unitName: string; now: string }): ReportResult {
  if (trip.closedAt === null) return { kind: 'unavailable', text: REPORT_UNAVAILABLE_TEXT }
  const snapshot = isObject(trip.snapshot) ? trip.snapshot : {}
  const summary = isObject(snapshot.summary) ? snapshot.summary : null
  const view = readStops(trip.snapshot, trip.snapshotVersion)
  const items = view.legacy ? [] : view.section.items
  const startedAt = summary && typeof summary.startedAt === 'string' ? summary.startedAt : trip.startedAt
  const endedAt = summary && typeof summary.endedAt === 'string' ? summary.endedAt : trip.closedAt
  const km = summary && isNum(summary.km) ? `${num(summary.km)} km` : 'No disponible'
  const results = lineResults(trip.snapshot)
  return {
    kind: 'ready',
    report: {
      title: REPORT_TITLE,
      disclaimer: REPORT_DISCLAIMER,
      header: { unit: ctx.unitName, tripId: trip.id, openedAt: when(trip.startedAt), closedAt: when(trip.closedAt), openedBy: user(trip.createdBy), closedBy: user(trip.closedBy), notes: trip.notes },
      summary: {
        km,
        kmNote: summary && !isNum(summary.km) && summary.kmUnavailable === 'distance_inconsistent' ? KM_INCONSISTENT_TEXT : null,
        start: summary ? point(summary.start) : '—',
        end: summary ? point(summary.end) : '—',
        duration: formatDuration(dayjs(endedAt).diff(dayjs(startedAt))),
      },
      coldChain: summary ? coldChain(trip, summary) : null,
      stops: view.legacy
        ? { legacy: true, text: LEGACY_STOPS_TEXT }
        : {
            legacy: false,
            partial: view.partial === true,
            minDwell: `Permanencia mínima considerada: ${num(view.section.minDwellMinutes)} min`,
            items: [...items].sort((a, b) => a.position - b.position).map(stopRow),
          },
      remitos: trip.remitos.map((r) => remitoRow(r, trip, items, results)),
      footer: { generatedAt: when(ctx.now), snapshotVersion: `Versión de registro ${trip.snapshotVersion ?? '—'}` },
    },
  }
}
