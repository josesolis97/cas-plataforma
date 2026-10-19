import { useMemo, useState } from 'react'
import { Select } from '@/components/ui/input'
import { formatDuration } from '@/lib/format'
import { cn } from '@/lib/utils'
import { downloadCsv } from './csv'
import { downloadXlsx } from './excel'
import { DEFAULT_MIN_STAY_MS, toUnitStays, type Stay, type UnitStay, type UnitStays } from './intervals'
import {
  UNIT_STAYS_CSV_HEADER,
  durationText,
  entryText,
  exitText,
  unitStaysCsvRows,
  unitStaysXlsxRows,
  unitStaysXlsxTotals,
  type StayNames,
} from './intervalsExport'
import { Empty, ExportButtons, Field, Td, Th } from './ui'

/** Filas que se dibujan; el CSV y el Excel llevan todas */
const MAX_ROWS = 1000

const MIN_STAY_OPTIONS = [0, 1, 2, 5, 10]

/** Estadías agrupadas por unidad, con el traslado entre una y otra; recalcula en local al cambiar la duración mínima */
export function GeofenceByUnit({
  stays,
  from,
  to,
  names,
  fileName,
}: {
  stays: Stay[]
  from: Date
  to: Date
  names: StayNames
  fileName: (ext: string) => string
}) {
  const [minStayMs, setMinStayMs] = useState(DEFAULT_MIN_STAY_MS)
  const units = useMemo(
    () =>
      toUnitStays(stays, from, to, { minStayMs }).sort((a, b) =>
        names.unit(a.unitId).localeCompare(names.unit(b.unitId), 'es', { numeric: true }),
      ),
    [stays, from, to, minStayMs, names],
  )
  const total = units.reduce((n, u) => n + u.stays.length, 0)
  let left = MAX_ROWS

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <Field label="Duración mínima" htmlFor="bu-min-stay">
          <Select id="bu-min-stay" value={minStayMs} onChange={(e) => setMinStayMs(Number(e.target.value))}>
            {MIN_STAY_OPTIONS.map((m) => (
              <option key={m} value={m * 60_000}>
                {m === 0 ? 'Mostrar todas' : `${m} min`}
              </option>
            ))}
          </Select>
        </Field>
        <ExportButtons
          onCsv={() => downloadCsv(fileName('csv'), [UNIT_STAYS_CSV_HEADER, ...unitStaysCsvRows(units, names)])}
          onXlsx={() => downloadByUnitXlsx(units, names, fileName('xlsx'))}
        />
      </div>

      {units.length === 0 ? (
        <Empty>Sin estadías de esa duración en el período.</Empty>
      ) : (
        units.map((u) => {
          // Sin presupuesto de filas no se dibuja el bloque (encabezado y tabla vacía)
          if (left <= 0) return null
          const rows = u.stays.slice(0, left)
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

function UnitBlock({ unit, rows, names }: { unit: UnitStays; rows: UnitStay[]; names: StayNames }) {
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
              <Th>Geocerca</Th>
              <Th>Entrada</Th>
              <Th>Salida</Th>
              <Th className="text-right">Duración</Th>
              <Th className="text-right">Traslado</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((s, i) => (
              <tr key={i} className="border-t border-line hover:bg-hover">
                <Td>{names.geofence(s.geofenceId)}</Td>
                <Td className={cn('data', s.beforePeriod && 'text-faint')}>{entryText(s)}</Td>
                <Td className={cn('data', s.stillInside && 'text-green-400')}>{exitText(s)}</Td>
                <Td className="data text-right" title={s.complete ? undefined : 'Al menos'}>
                  {durationText(s)}
                </Td>
                <Td className="data text-right">{s.travelMs === null ? '—' : formatDuration(s.travelMs)}</Td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}

function downloadByUnitXlsx(units: UnitStays[], names: StayNames, file: string) {
  return downloadXlsx(file, [
    {
      name: 'Por unidad',
      columns: [
        { header: 'Unidad', width: 24 },
        { header: 'Geocerca', width: 26 },
        { header: 'Entrada', width: 20 },
        { header: 'Salida', width: 20 },
        { header: 'Duración', width: 12 },
        { header: 'Traslado', width: 12 },
        { header: 'Duración parcial', width: 16 },
      ],
      rows: unitStaysXlsxRows(units, names),
    },
    {
      name: 'Totales por unidad',
      columns: [
        { header: 'Unidad', width: 24 },
        { header: 'Entradas', width: 10 },
        { header: 'Tiempo adentro', width: 14 },
        { header: 'Traslado', width: 12 },
      ],
      rows: unitStaysXlsxTotals(units, names),
    },
  ])
}
