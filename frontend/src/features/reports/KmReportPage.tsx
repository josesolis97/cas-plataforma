import { Search } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { UnitSelect } from '@/features/live/UnitSelect'
import { useUnitRows } from '@/features/live/useUnitRows'
import { useDailyReport, useReportTrips, type KmQuery } from '@/features/odometer/hooks'
import {
  buildMatrix,
  cellText,
  dailyGrid,
  defaultRange,
  FLEET,
  formatDay,
  rangeError,
  TRIP_HEAD,
  tripGrid,
  tripsTotal,
  type DailyMatrix,
} from '@/features/odometer/kmRows'
import { formatKm, formatNum } from '@/features/odometer/partial'
import type { DailyReport, Trip } from '@/features/odometer/service'
import { TripsTable } from '@/features/odometer/TripsTable'
import { cn } from '@/lib/utils'
import { downloadXlsx, xlsxDate, xlsxDateTime, xlsxKm } from './excel'
import { Empty, ExportButtons, Field, ReportTabs, Stat, Td, Th } from './ui'

type Tab = 'daily' | 'trips'

const TABS: { id: Tab; label: string }[] = [
  { id: 'daily', label: 'Por día' },
  { id: 'trips', label: 'Viajes' },
]

export function KmReportPage() {
  const rows = useUnitRows()
  const initial = useMemo(() => defaultRange(), [])
  const [target, setTarget] = useState(FLEET)
  const [from, setFrom] = useState(initial.from)
  const [to, setTo] = useState(initial.to)
  const [search, setSearch] = useState<KmQuery | null>(null)
  const [tab, setTab] = useState<Tab>('daily')

  const error = rangeError(target, from, to)
  const daily = useDailyReport(search)
  const trips = useReportTrips(search)
  const unitName = useMemo(() => new Map(rows.map((r) => [r.unit.id, r.unit.name])), [rows])
  const deviceName = (id: number) => unitName.get(id) ?? `Unidad ${id}`

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!error) setSearch({ target, from, to })
  }
  const busy = daily.isFetching || trips.isFetching

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl space-y-4 p-3 sm:p-5">
        <ReportTabs />
        <form onSubmit={submit} className="glass space-y-3 rounded-2xl p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-base font-semibold">Kilometraje</h2>
            <p className="text-xs text-muted">
              Días cerrados: el día de hoy no se incluye (se ve en vivo en el panel de la unidad).
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1.4fr_1fr_1fr_auto] lg:items-end">
            <Field label="Unidad" htmlFor="k-target">
              <UnitSelect id="k-target" value={target} onChange={setTarget} all />
            </Field>
            <Field label="Desde" htmlFor="k-from">
              <Input id="k-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </Field>
            <Field label="Hasta" htmlFor="k-to">
              <Input id="k-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
            </Field>
            <Button type="submit" disabled={!!error || busy}>
              {busy ? <Spinner className="text-current" /> : <Search />}
              Generar
            </Button>
          </div>
          {error && <p className="text-xs text-red-400">{error}</p>}
        </form>

        {!search ? (
          <Empty>Elegí una unidad o todas, y el período, y generá el reporte.</Empty>
        ) : daily.isPending || trips.isPending ? (
          <Empty>
            <Spinner />
          </Empty>
        ) : daily.isError || trips.isError ? (
          <Empty>No se pudo generar el reporte: {(daily.error ?? trips.error)?.message}</Empty>
        ) : (
          <Results
            search={search}
            report={daily.data}
            trips={trips.data}
            tab={tab}
            onTab={setTab}
            deviceName={deviceName}
            scopeName={search.target === FLEET ? 'Todas las unidades' : deviceName(Number(search.target))}
          />
        )}
      </div>
    </div>
  )
}

interface ResultsProps {
  search: KmQuery
  report: DailyReport
  trips: Trip[]
  tab: Tab
  onTab: (t: Tab) => void
  deviceName: (id: number) => string
  scopeName: string
}

function Results({ search, report, trips, tab, onTab, deviceName, scopeName }: ResultsProps) {
  const fleet = search.target === FLEET
  const matrix = useMemo(() => buildMatrix(report), [report])
  const fileName = (ext: string) =>
    `kilometraje_${scopeName.replace(/[^\p{L}\p{N}_-]+/gu, '_')}_${search.from.replaceAll('-', '')}-${search.to.replaceAll('-', '')}.${ext}`

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <nav className="glass flex w-fit gap-1 rounded-xl p-1">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => onTab(t.id)}
              className={cn(
                'rounded-lg px-3 py-1.5 text-xs font-medium transition-all',
                tab === t.id ? 'bg-brand/15 text-brand' : 'text-muted hover:text-fg',
              )}
            >
              {t.label}
            </button>
          ))}
        </nav>
        <ExportButtons
          onXlsx={() => downloadXlsx(fileName('xlsx'), kmSheets(matrix, trips, fleet, deviceName))}
          onPdf={async () => {
            const { downloadKmPdf } = await import('./pdf')
            await downloadKmPdf({
              scopeName,
              from: search.from,
              to: search.to,
              fleet,
              matrix,
              trips,
              deviceName,
              fileName: fileName('pdf'),
            })
          }}
        />
      </div>
      {tab === 'daily' ? (
        <DailyTab matrix={matrix} fleet={fleet} lastClosed={report.lastClosedDate} scopeName={scopeName} />
      ) : (
        <TripsTab trips={trips} fleet={fleet} deviceName={deviceName} scopeName={scopeName} />
      )}
    </div>
  )
}

function DailyTab({ matrix, fleet, lastClosed, scopeName }: { matrix: DailyMatrix; fleet: boolean; lastClosed: string | null; scopeName: string }) {
  if (matrix.dates.length === 0) {
    return (
      <Empty>
        {lastClosed
          ? `No hay días cerrados en ese período. El último día cerrado es el ${formatDay(lastClosed)}.`
          : 'Todavía no hay días cerrados.'}
      </Empty>
    )
  }
  return (
    <div className="space-y-4">
      <div className={cn('grid gap-2 sm:gap-3', fleet ? 'grid-cols-3' : 'grid-cols-2')}>
        <Stat label="Total" value={formatKm(matrix.total)} />
        <Stat label="Días" value={matrix.dates.length.toLocaleString('es-AR')} />
        {fleet && <Stat label="Unidades" value={matrix.rows.length.toLocaleString('es-AR')} />}
      </div>
      {!fleet && matrix.rows[0] && <Bars matrix={matrix} />}
      <section className="glass overflow-hidden rounded-2xl">
        <h3 className="eyebrow border-b border-line px-4 py-2.5">Por día · {scopeName}</h3>
        <div className="overflow-x-auto">{fleet ? <FleetMatrix matrix={matrix} /> : <SingleTable matrix={matrix} />}</div>
        {lastClosed && (
          <p className="border-t border-line px-4 py-2 text-xs text-muted">
            Datos hasta el {formatDay(lastClosed)}. Los días sin lectura figuran sin datos y suman 0.
          </p>
        )}
      </section>
    </div>
  )
}

function SingleTable({ matrix }: { matrix: DailyMatrix }) {
  const grid = dailyGrid(matrix, false)
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="eyebrow text-left">
          <Th>{grid.head[0]}</Th>
          <Th className="text-right">Km</Th>
        </tr>
      </thead>
      <tbody>
        {grid.body.map((r) => (
          <tr key={String(r[0])} className="border-t border-line hover:bg-hover">
            <Td className="data">{r[0]}</Td>
            <Td className={cn('data text-right', r[1] === null && 'text-faint')}>
              {r[1] === null ? 'sin datos' : formatNum(r[1] as number)}
            </Td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr className="border-t border-line-strong font-semibold">
          <Td>{grid.foot[0]}</Td>
          <Td className="data text-right">{cellText(grid.foot[1])}</Td>
        </tr>
      </tfoot>
    </table>
  )
}

function FleetMatrix({ matrix }: { matrix: DailyMatrix }) {
  const grid = dailyGrid(matrix, true)
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="eyebrow text-left">
          {grid.head.map((h, i) => (
            <Th key={i} className={cn(i > 0 && 'text-right')}>
              {h}
            </Th>
          ))}
        </tr>
      </thead>
      <tbody>
        {grid.body.map((r) => (
          <tr key={String(r[0])} className="border-t border-line hover:bg-hover">
            {r.map((v, i) => (
              <Td
                key={i}
                className={cn(i === 0 ? 'font-medium' : 'data text-right', v === null && 'text-faint', i === r.length - 1 && 'font-semibold')}
                title={v === null ? 'sin datos' : undefined}
              >
                {cellText(v)}
              </Td>
            ))}
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr className="border-t border-line-strong font-semibold">
          {grid.foot.map((v, i) => (
            <Td key={i} className={cn(i > 0 && 'data text-right')}>
              {cellText(v)}
            </Td>
          ))}
        </tr>
      </tfoot>
    </table>
  )
}

/** One bar per day, scaled to the busiest day; plain CSS, no chart library */
function Bars({ matrix }: { matrix: DailyMatrix }) {
  const cells = matrix.rows[0].cells
  const max = Math.max(...cells.map((c) => c.km), 0)
  return (
    <section className="glass rounded-2xl p-4">
      <h3 className="eyebrow mb-3">Km por día</h3>
      <div className="flex h-32 items-end gap-px" role="img" aria-label="Gráfico de km por día">
        {cells.map((c, i) => (
          <div
            key={matrix.dates[i]}
            className="flex h-full min-w-px flex-1 items-end"
            title={`${formatDay(matrix.dates[i])}: ${c.noData ? 'sin datos' : formatKm(c.km)}`}
          >
            <div
              className={cn('w-full rounded-t-sm', c.noData ? 'bg-line-strong' : 'bg-brand/70')}
              style={{ height: max > 0 ? `${Math.max((c.km / max) * 100, c.km > 0 ? 2 : 0)}%` : 0 }}
            />
          </div>
        ))}
      </div>
      <div className="data mt-1.5 flex justify-between text-[11px] text-faint">
        <span>{formatDay(matrix.dates[0])}</span>
        <span>{formatDay(matrix.dates[matrix.dates.length - 1])}</span>
      </div>
    </section>
  )
}

function TripsTab({ trips, fleet, deviceName, scopeName }: { trips: Trip[]; fleet: boolean; deviceName: (id: number) => string; scopeName: string }) {
  if (trips.length === 0) return <Empty>No hay viajes guardados en ese período.</Empty>
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2 sm:gap-3">
        <Stat label="Viajes" value={trips.length.toLocaleString('es-AR')} />
        <Stat label="Km en viajes" value={formatKm(tripsTotal(trips))} />
      </div>
      <section className="glass overflow-hidden rounded-2xl">
        <h3 className="eyebrow border-b border-line px-4 py-2.5">Viajes · {scopeName}</h3>
        <div className="p-3">
          <TripsTable trips={trips} deviceName={fleet ? deviceName : undefined} />
        </div>
      </section>
    </div>
  )
}

function kmSheets(matrix: DailyMatrix, trips: Trip[], fleet: boolean, deviceName: (id: number) => string) {
  const grid = dailyGrid(matrix, fleet)
  const num = (v: string | number | null) => (typeof v === 'number' ? xlsxKm(v) : (v ?? ''))
  return [
    {
      name: 'Por día',
      columns: grid.head.map((header, i) => ({ header, width: i === 0 ? (fleet ? 24 : 14) : fleet ? 10 : 12 })),
      rows: [
        ...matrix.dates.length
          ? grid.body.map((r, ri) =>
              r.map((v, i) => (!fleet && i === 0 ? xlsxDate(matrix.dates[ri]) : i === 0 ? v : num(v))),
            )
          : [],
        grid.foot.map((v, i) => (i === 0 ? v : num(v))),
      ],
    },
    {
      name: 'Viajes',
      columns: TRIP_HEAD.map((header, i) => ({ header, width: [24, 20, 20, 12, 18, 40][i] })),
      rows: tripGrid(trips, deviceName).map((r) => [
        r[0],
        xlsxDateTime(r[1] as string),
        xlsxDateTime(r[2] as string),
        r[3] === null ? '—' : xlsxKm(r[3] as number),
        r[4],
        r[5],
      ]),
    },
  ]
}
