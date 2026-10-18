import { useMemo, useState } from 'react'
import type { UnitEvent } from '@/api'
import { Select } from '@/components/ui/input'
import { formatDateTime, formatDuration } from '@/lib/format'
import { cn } from '@/lib/utils'
import { downloadCsv } from './csv'
import { downloadXlsx, xlsxDateTime, xlsxDuration } from './excel'
import { toTimeline, DEFAULT_MIN_STAY_MS, type TimelineRow, type UnitTimeline } from './timeline'
import { Empty, ExportButtons, Field, Td, Th } from './ui'

/** Filas del cronológico que se dibujan; el CSV y el Excel llevan todas */
const MAX_ROWS = 1000

const MIN_STAY_OPTIONS = [0, 1, 2, 5, 10]

export interface TimelineNames {
  unit: (id: number) => string
  geofence: (id: number) => string
}

const minutes = (ms: number | null) => (ms === null ? '' : String(Math.round(ms / 60_000)))

/** Texto de duración; con "≥" cuando es un mínimo porque falta la entrada o la salida */
const insideText = (r: TimelineRow) =>
  r.insideMs === null ? '—' : `${r.beforePeriod || r.stillInside ? '≥ ' : ''}${formatDuration(r.insideMs)}`

const eventText = (r: TimelineRow) => (r.kind === 'enter' ? 'Entrada' : 'Salida')

const note = (r: TimelineRow) => (r.beforePeriod ? 'Antes del período' : r.stillInside ? 'Sigue adentro' : '')

/** Cronológico de entradas y salidas por unidad; recalcula en local al cambiar la duración mínima */
export function GeofenceTimeline({
  events,
  from,
  to,
  names,
  fileName,
}: {
  events: UnitEvent[]
  from: Date
  to: Date
  names: TimelineNames
  fileName: (ext: string) => string
}) {
  const [minStayMs, setMinStayMs] = useState(DEFAULT_MIN_STAY_MS)
  const units = useMemo(
    () =>
      toTimeline(events, from, to, { minStayMs }).sort((a, b) =>
        names.unit(a.unitId).localeCompare(names.unit(b.unitId), 'es', { numeric: true }),
      ),
    // names cambia de identidad en cada render, pero solo depende del catálogo
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [events, from, to, minStayMs],
  )
  const total = units.reduce((n, u) => n + u.rows.length, 0)
  let left = MAX_ROWS

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <Field label="Duración mínima" htmlFor="tl-min-stay">
          <Select id="tl-min-stay" value={minStayMs} onChange={(e) => setMinStayMs(Number(e.target.value))}>
            {MIN_STAY_OPTIONS.map((m) => (
              <option key={m} value={m * 60_000}>
                {m === 0 ? 'Mostrar todas' : `${m} min`}
              </option>
            ))}
          </Select>
        </Field>
        <ExportButtons
          onCsv={() => downloadTimelineCsv(units, names, fileName('csv'))}
          onXlsx={() => downloadTimelineXlsx(units, names, fileName('xlsx'))}
        />
      </div>

      {units.length === 0 ? (
        <Empty>Sin estadías de esa duración en el período.</Empty>
      ) : (
        units.map((u) => {
          const rows = u.rows.slice(0, Math.max(0, left))
          left -= rows.length
          return <UnitBlock key={u.unitId} unit={u} rows={rows} names={names} />
        })
      )}
      {total > MAX_ROWS && (
        <p className="text-xs text-muted">
          Se muestran {MAX_ROWS} de {total.toLocaleString('es-AR')} filas. El CSV y el Excel las incluyen todas.
        </p>
      )}
    </div>
  )
}

function UnitBlock({ unit, rows, names }: { unit: UnitTimeline; rows: TimelineRow[]; names: TimelineNames }) {
  const t = unit.totals
  return (
    <details open className="glass overflow-hidden rounded-2xl">
      <summary className="flex cursor-pointer flex-wrap items-baseline gap-x-4 gap-y-1 border-b border-line px-4 py-2.5">
        <span className="text-sm font-semibold">{names.unit(unit.unitId)}</span>
        <span className="data text-xs text-muted">
          {t.entries} {t.entries === 1 ? 'entrada' : 'entradas'} · adentro {formatDuration(t.insideMs)} · en traslado{' '}
          {formatDuration(t.travelMs)}
        </span>
      </summary>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="eyebrow text-left">
              <Th>Fecha/hora</Th>
              <Th>Geocerca</Th>
              <Th>Evento</Th>
              <Th className="text-right">Tiempo adentro</Th>
              <Th className="text-right">Traslado</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="border-t border-line hover:bg-hover">
                <Td className="data">{formatDateTime(r.time)}</Td>
                <Td>{names.geofence(r.geofenceId)}</Td>
                <Td className={cn(r.kind === 'enter' ? 'text-green-400' : 'text-muted')} title={note(r) || undefined}>
                  {eventText(r)}
                  {note(r) && <span className="ml-2 text-xs text-faint">{note(r)}</span>}
                </Td>
                <Td className="data text-right">{insideText(r)}</Td>
                <Td className="data text-right">{r.travelMs === null ? '—' : formatDuration(r.travelMs)}</Td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}

const flat = (units: UnitTimeline[]) => units.flatMap((u) => u.rows)

function downloadTimelineCsv(units: UnitTimeline[], names: TimelineNames, file: string) {
  downloadCsv(file, [
    ['Unidad', 'Fecha/hora', 'Geocerca', 'Evento', 'Tiempo adentro (min)', 'Traslado (min)', 'Nota'],
    ...flat(units).map((r) => [
      names.unit(r.unitId),
      formatDateTime(r.time),
      names.geofence(r.geofenceId),
      eventText(r),
      minutes(r.insideMs),
      minutes(r.travelMs),
      note(r),
    ]),
  ])
}

function downloadTimelineXlsx(units: UnitTimeline[], names: TimelineNames, file: string) {
  return downloadXlsx(file, [
    {
      name: 'Cronológico',
      columns: [
        { header: 'Unidad', width: 24 },
        { header: 'Fecha/hora', width: 20 },
        { header: 'Geocerca', width: 26 },
        { header: 'Evento', width: 10 },
        { header: 'Tiempo adentro', width: 14 },
        { header: 'Traslado', width: 12 },
        { header: 'Nota', width: 18 },
      ],
      rows: flat(units).map((r) => [
        names.unit(r.unitId),
        xlsxDateTime(r.time),
        names.geofence(r.geofenceId),
        eventText(r),
        r.insideMs === null ? '' : xlsxDuration(r.insideMs),
        r.travelMs === null ? '' : xlsxDuration(r.travelMs),
        note(r),
      ]),
    },
    {
      name: 'Totales por unidad',
      columns: [
        { header: 'Unidad', width: 24 },
        { header: 'Entradas', width: 10 },
        { header: 'Tiempo adentro', width: 14 },
        { header: 'Traslado', width: 12 },
      ],
      rows: units.map((u) => [
        names.unit(u.unitId),
        u.totals.entries,
        xlsxDuration(u.totals.insideMs),
        xlsxDuration(u.totals.travelMs),
      ]),
    },
  ])
}
