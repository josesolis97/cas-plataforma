import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useMemo, useRef, useState, type FormEvent } from 'react'
import { Combobox } from '@/components/Combobox'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { ALL_UNITS, GROUP_PREFIX, unitsInTarget, useGeofences, useGroupNames, useGroups } from '@/features/live/useCatalog'
import { UnitSelect } from '@/features/live/UnitSelect'
import { useUnitRows } from '@/features/live/useUnitRows'
import { errorText } from '@/lib/errors'
import { dayjs } from '@/lib/format'
import { cn } from '@/lib/utils'
import { exportFileName, geofenceFileName, scopeFileName } from '../reports/fileName'
import { GenerateButton, PeriodPresets, RangeError, RangeFields } from '../reports/form'
import { geofenceOptions } from '../reports/geofenceOptions'
import { paginate } from '../reports/pagination'
import type { PeriodPreset } from '../reports/period'
import { Empty, ExportButtons, Field, ReportTabs, Stat, Td, Th } from '../reports/ui'
import { downloadWaitPdf, downloadWaitXlsx } from './exports'
import { useWaitReport } from './hooks'
import { REPORT_HEAD, TRUNCATED_NOTICE, pdfConfirmMessage, WAIT_REPORT_MAX_DAYS, baToday, reportDisplayRows, reportRangeError } from './reportView'
import type { WaitReport, WaitReportQuery } from './service'

const DAY_FORMAT = 'YYYY-MM-DD'

const PRESETS: PeriodPreset[] = [
  { label: 'Hoy', range: (now) => [now.startOf('day'), now.startOf('day')] },
  { label: 'Ayer', range: (now) => [now.subtract(1, 'day').startOf('day'), now.subtract(1, 'day').startOf('day')] },
  { label: 'Últimos 7 días', range: (now) => [now.subtract(6, 'day').startOf('day'), now.startOf('day')] },
  { label: 'Últimos 30 días', range: (now) => [now.subtract(29, 'day').startOf('day'), now.startOf('day')] },
]

/** The Buenos Aires "today" as a local date at midnight, so the presets count Buenos Aires days on any device */
const baNow = () => dayjs(baToday())

interface Search {
  query: WaitReportQuery
  /** For the file name and the PDF header */
  unitLabel: string
  scope: string
  geofenceLabel: string
  geofenceFile: string
}

/** "Tiempos de espera": the waits of the units the user sees, filtered by the day they ENTERED the geofence */
export function WaitReportPage() {
  const rows = useUnitRows()
  const geofences = useGeofences().data
  const groups = useGroups().data
  const groupNames = useGroupNames(groups)
  const groupById = useMemo(() => new Map((groups ?? []).map((g) => [g.id, g])), [groups])
  const sortedGeofences = useMemo(() => [...(geofences ?? [])].sort((a, b) => a.name.localeCompare(b.name, 'es', { numeric: true })), [geofences])
  const geofenceChoices = useMemo(() => geofenceOptions(sortedGeofences), [sortedGeofences])

  const [from, setFrom] = useState(() => baNow().subtract(6, 'day').format(DAY_FORMAT))
  const [to, setTo] = useState(() => baNow().format(DAY_FORMAT))
  const [geofence, setGeofence] = useState('all')
  const [units, setUnits] = useState(ALL_UNITS)
  const [exceeded, setExceeded] = useState(false)
  const [sinOperacion, setSinOperacion] = useState(false)
  const [search, setSearch] = useState<Search | null>(null)
  const [noUnits, setNoUnits] = useState(false)
  // Bumped on every Generar: the results remount, so the table starts at page 1 even if the data came back identical
  const [run, setRun] = useState(0)

  const rangeError = reportRangeError(from, to)
  const report = useWaitReport(search?.query ?? null)

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (rangeError) return
    let deviceIds: number[] | null = null
    if (units !== ALL_UNITS) {
      deviceIds = unitsInTarget(rows.map((r) => r.unit), units, groupById).map((u) => u.id)
      setNoUnits(deviceIds.length === 0)
      if (deviceIds.length === 0) return setSearch(null)
    } else setNoUnits(false)
    const unitName = new Map(rows.map((r) => [r.unit.id, r.unit.name]))
    const geofenceName = new Map((geofences ?? []).map((g) => [g.id, g.name]))
    const group = units.startsWith(GROUP_PREFIX) ? groupNames.get(Number(units.slice(GROUP_PREFIX.length))) : undefined
    const single = units !== ALL_UNITS && !units.startsWith(GROUP_PREFIX)
    setRun((r) => r + 1)
    const query: WaitReportQuery = { from, to, deviceIds, geofenceId: geofence === 'all' ? null : Number(geofence), exceeded, sinOperacion }
    // The same query again keeps its cache key: ask the service again explicitly
    if (search && JSON.stringify(search.query) === JSON.stringify(query)) void report.refetch()
    setSearch({
      query,
      unitLabel: units === ALL_UNITS ? 'Todas las unidades' : single ? (unitName.get(Number(units)) ?? `Unidad ${units}`) : group ? `Grupo ${group}` : 'Grupo',
      scope: scopeFileName(units === ALL_UNITS ? { kind: 'fleet' } : single ? { kind: 'unit', name: unitName.get(Number(units)) } : { kind: 'group', name: group }),
      geofenceLabel: geofence === 'all' ? 'Todas' : (geofenceName.get(Number(geofence)) ?? 'Geocerca'),
      geofenceFile: geofenceFileName(geofence === 'all' ? 'all' : 'single', geofenceName.get(Number(geofence))),
    })
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl space-y-4 p-3 sm:p-5">
        <ReportTabs />
        <form onSubmit={submit} className="glass space-y-3 rounded-2xl p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-base font-semibold">Tiempos de espera</h2>
            <p className="text-xs text-muted">
              Las esperas que empezaron en esos días, hora de Buenos Aires. Máximo {WAIT_REPORT_MAX_DAYS} días.
            </p>
          </div>
          <PeriodPresets
            presets={PRESETS}
            format={DAY_FORMAT}
            now={baNow()}
            onPick={(r) => {
              setFrom(r.from)
              setTo(r.to)
            }}
          />
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1.2fr_1.2fr_auto] lg:items-end">
            <RangeFields idPrefix="w" type="date" from={from} to={to} onFrom={setFrom} onTo={setTo} />
            <Field label="Geocerca" htmlFor="w-geofence">
              <Combobox id="w-geofence" value={geofence} onChange={setGeofence} groups={geofenceChoices} placeholder="Elegí una geocerca…" />
            </Field>
            <Field label="Unidades" htmlFor="w-units">
              <UnitSelect id="w-units" value={units} onChange={setUnits} groups all />
            </Field>
            <GenerateButton disabled={!!rangeError} busy={report.isFetching} />
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2 text-xs text-muted">
              <Switch checked={exceeded} onChange={() => setExceeded((v) => !v)} aria-label="Solo superadas" title="Solo las esperas que pasaron su límite" />
              Solo superadas
            </label>
            <label className="flex items-center gap-2 text-xs text-muted">
              <Switch checked={sinOperacion} onChange={() => setSinOperacion((v) => !v)} aria-label="Solo sin operación" title="Solo las que se fueron sin que empezara la operación" />
              Solo sin operación
            </label>
          </div>
          <RangeError message={rangeError && (from || to) ? rangeError : null} />
        </form>

        {noUnits ? (
          <Empty>No hay unidades en ese grupo.</Empty>
        ) : !search ? (
          <Empty>Elegí el período y generá el reporte.</Empty>
        ) : report.isPending ? (
          <Empty>
            <div role="status" aria-label="Cargando esperas">
              <Spinner />
            </div>
          </Empty>
        ) : report.isError ? (
          <Empty>
            <div role="alert" className="space-y-3">
              <p>No se pudo generar el reporte: {errorText(report.error)}</p>
              <Button variant="outline" size="sm" onClick={() => void report.refetch()} disabled={report.isFetching}>
                Reintentar
              </Button>
            </div>
          </Empty>
        ) : report.data.items.length === 0 ? (
          <Empty>No hay esperas en ese período con esos filtros.</Empty>
        ) : (
          <Results key={run} data={report.data} search={search} />
        )}
      </div>
    </div>
  )
}

function Results({ data, search }: { data: WaitReport; search: Search }) {
  const { query } = search
  const display = useMemo(() => reportDisplayRows(data.items), [data.items])
  const overCount = data.items.filter((r) => r.exceeded).length
  const fileName = (ext: string) => exportFileName('tiempos-espera', [search.scope, search.geofenceFile], query.from, query.to, ext)

  // The parent remounts this component on every Generar (key), so a new or identical result starts at page 1
  const [requestedPage, setRequestedPage] = useState(1)
  const pageInfo = paginate(display.length, requestedPage)
  const section = useRef<HTMLElement>(null)
  const setPage = (page: number) => {
    setRequestedPage(page)
    section.current?.scrollIntoView({ block: 'start' })
  }
  const shown = display.slice(pageInfo.start, pageInfo.end)
  const total = display.length.toLocaleString('es-AR')

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2 sm:gap-3">
        <Stat label="Esperas" value={total} />
        <Stat label="Superadas" value={overCount.toLocaleString('es-AR')} />
      </div>

      {data.truncated && (
        <p role="status" className="rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-sm text-amber-200">
          {TRUNCATED_NOTICE}
        </p>
      )}

      <section ref={section} className="glass overflow-hidden rounded-2xl">
        <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2">
          <h3 className="eyebrow min-w-0 flex-1 truncate">Esperas · {search.unitLabel}</h3>
          <ExportButtons
            onXlsx={() => downloadWaitXlsx(fileName('xlsx'), data.items, data.truncated)}
            onPdf={async () => {
              // The export keeps every row; the user only gets a chance to prefer the faster Excel
              const hint = pdfConfirmMessage(data.items.length)
              if (hint && !window.confirm(hint)) return
              await downloadWaitPdf({
                rows: data.items,
                fileName: fileName('pdf'),
                header: {
                  from: query.from,
                  to: query.to,
                  unit: search.unitLabel,
                  geofence: search.geofenceLabel,
                  exceeded: query.exceeded,
                  sinOperacion: query.sinOperacion,
                  truncated: data.truncated,
                },
              })
            }}
          />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm" aria-label="Tiempos de espera">
            <thead>
              <tr className="eyebrow text-left">
                {REPORT_HEAD.map((h, i) => (
                  <Th key={h} className={cn(i >= 5 && i <= 7 && 'text-right')}>
                    {h}
                  </Th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id} className={cn('border-t border-line hover:bg-hover', r.over && 'bg-red-400/5')}>
                  {r.cells.map((cell, i) => (
                    <Td
                      key={i}
                      className={cn(
                        i === 0 && 'font-medium',
                        i >= 2 && i <= 7 && 'data',
                        i >= 5 && i <= 7 && 'text-right',
                        cell === '—' && 'text-faint',
                        // Over the limit: the wait and the "Superada" mark
                        r.over && (i === 5 || i === 8) && 'font-semibold text-red-400',
                        i === 9 && cell === 'Sí' && 'text-amber-300',
                      )}
                    >
                      {cell}
                      {i === 0 &&
                        r.flags.map((f) => (
                          <span key={f} className="ml-2 rounded-full border border-line px-1.5 py-0.5 text-[10px] font-normal text-muted">
                            {f}
                          </span>
                        ))}
                    </Td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {pageInfo.totalPages > 1 && (
          <nav aria-label="Paginación" className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2">
            <div className="space-y-0.5">
              <p className="text-xs text-muted">
                Mostrando {pageInfo.from.toLocaleString('es-AR')}–{pageInfo.to.toLocaleString('es-AR')} de {total} esperas
              </p>
              <p className="text-xs text-muted">Las exportaciones incluyen las {total} esperas</p>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" aria-label="Página anterior" disabled={pageInfo.page <= 1} onClick={() => setPage(pageInfo.page - 1)}>
                <ChevronLeft className="size-4" aria-hidden />
              </Button>
              <span className="data text-xs text-muted" aria-live="polite">
                Página {pageInfo.page.toLocaleString('es-AR')} de {pageInfo.totalPages.toLocaleString('es-AR')}
              </span>
              <Button variant="outline" size="sm" aria-label="Página siguiente" disabled={pageInfo.page >= pageInfo.totalPages} onClick={() => setPage(pageInfo.page + 1)}>
                <ChevronRight className="size-4" aria-hidden />
              </Button>
            </div>
          </nav>
        )}
      </section>
    </div>
  )
}
