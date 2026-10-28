import { useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { api, type Unit } from '@/api'
import { Spinner } from '@/components/Spinner'
import { UnitSelect } from '@/features/live/UnitSelect'
import { useUnitRows } from '@/features/live/useUnitRows'
import { errorText } from '@/lib/errors'
import { dayjs, formatDateTime } from '@/lib/format'
import { cn } from '@/lib/utils'
import { addressCache, applyAddresses, coordKey, coordsToLookup, countWithoutAddress, resolveAddresses } from './addresses'
import { downloadXlsx } from './excel'
import { exportFileName } from './fileName'
import { GenerateButton, PeriodPresets, RangeError, RangeFields } from './form'
import { DATETIME_FORMAT, type PeriodPreset } from './period'
import {
  EMPTY_TEMP,
  PDF_MAX_ROWS,
  hasTemperatureSensor,
  routeHead,
  ROUTE_MAX_DAYS,
  buildRouteRows,
  ignitionText,
  capForPdf,
  pdfLimitNote,
  routeRangeError,
  routeSheets,
  speedText,
  summarizeTemperature,
  tempText,
  type RouteMeta,
  type RouteRow,
} from './routeRows'
import { Button } from '@/components/ui/button'
import { paginate } from './pagination'
import { Empty, ExportButtons, Field, ReportTabs, Stat, Td, Th } from './ui'

const PRESETS: PeriodPreset[] = [
  { label: 'Hoy', range: (now) => [now.startOf('day'), now] },
  { label: 'Ayer', range: (now) => [now.subtract(1, 'day').startOf('day'), now.startOf('day')] },
  { label: 'Últimos 3 días', range: (now) => [now.subtract(3, 'day'), now] },
  { label: `Últimos ${ROUTE_MAX_DAYS} días`, range: (now) => [now.subtract(ROUTE_MAX_DAYS, 'day'), now] },
]

interface ReportSearch {
  unit: Unit
  from: string
  to: string
}

export function RouteReportPage() {
  const rows = useUnitRows()
  const [target, setTarget] = useState('')
  const [from, setFrom] = useState(() => dayjs().startOf('day').format(DATETIME_FORMAT))
  const [to, setTo] = useState(() => dayjs().format(DATETIME_FORMAT))
  const [search, setSearch] = useState<ReportSearch | null>(null)
  // Bumped on every Generar: the results remount, so the table starts at page 1 even if the data came back identical
  const [run, setRun] = useState(0)

  const error = routeRangeError(target, from, to)

  const report = useQuery({
    queryKey: ['route-report', search?.unit.id, search?.from, search?.to],
    queryFn: async ({ signal }) => {
      const positions = await api.getRouteReport(search!.unit.id, dayjs(search!.from).toDate(), dayjs(search!.to).toDate(), signal)
      return { rows: buildRouteRows(search!.unit, positions), hasTemp: hasTemperatureSensor(search!.unit, positions) }
    },
    enabled: !!search,
    // The period often ends at "now": never serve a cached copy of a report
    staleTime: 0,
  })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const unit = rows.find((r) => String(r.unit.id) === target)?.unit
    if (!unit || error) return
    setRun((r) => r + 1)
    // Same query as the current one: the key does not change, so ask the server again explicitly
    if (search && search.unit.id === unit.id && search.from === from && search.to === to) void report.refetch()
    else setSearch({ unit, from, to })
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl space-y-4 p-3 sm:p-5">
        <ReportTabs />
        <form onSubmit={submit} className="glass space-y-3 rounded-2xl p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-base font-semibold">Recorrido</h2>
            <p className="text-xs text-muted">
              Posiciones de la unidad con velocidad y temperatura. Máximo {ROUTE_MAX_DAYS} días.
            </p>
          </div>
          <PeriodPresets
            presets={PRESETS}
            format={DATETIME_FORMAT}
            onPick={(r) => {
              setFrom(r.from)
              setTo(r.to)
            }}
          />
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1.4fr_1fr_1fr_auto] lg:items-end">
            <Field label="Unidad" htmlFor="r-target">
              <UnitSelect id="r-target" value={target} onChange={setTarget} />
            </Field>
            <RangeFields idPrefix="r" from={from} to={to} onFrom={setFrom} onTo={setTo} />
            <GenerateButton disabled={!!error} busy={report.isFetching} />
          </div>
          <RangeError message={target ? error : null} />
        </form>

        {!search ? (
          <Empty>Elegí una unidad y el período, y generá el reporte.</Empty>
        ) : report.isPending ? (
          <Empty>
            <Spinner />
          </Empty>
        ) : report.isError ? (
          <Empty>
            <div className="space-y-3">
              <p>No se pudo generar el reporte: {errorText(report.error)}</p>
              <Button variant="outline" size="sm" onClick={() => void report.refetch()} disabled={report.isFetching}>
                Reintentar
              </Button>
            </div>
          </Empty>
        ) : report.data.rows.length === 0 ? (
          <Empty>La unidad no informó posiciones en ese período.</Empty>
        ) : (
          <Results key={run} rows={report.data.rows} hasTemp={report.data.hasTemp} search={search} />
        )}
      </div>
    </div>
  )
}

/** Looks up the addresses of the rows on screen, progressively; leaving or regenerating cancels what is pending */
function useVisibleAddresses(rows: RouteRow[]) {
  const [, setTick] = useState(0)
  useEffect(() => {
    const coords = coordsToLookup(rows)
    if (coords.length === 0) return
    const controller = new AbortController()
    resolveAddresses(coords, {
      signal: controller.signal,
      onResolved: () => setTick((t) => t + 1),
    }).catch(() => {})
    return () => controller.abort()
  }, [rows])
}

/** The address when known; until it resolves (or if it never does) the coordinates, muted */
function AddressCell({ row }: { row: RouteRow }) {
  const address = row.address ?? addressCache.get(coordKey(row.lat, row.lng)) ?? null
  const text = address ?? row.location
  return (
    <Td className={cn('max-w-xs truncate', !address && 'text-faint')} title={text}>
      {text}
    </Td>
  )
}

function Results({ rows, hasTemp, search }: { rows: RouteRow[]; hasTemp: boolean; search: ReportSearch }) {
  const summary = useMemo(() => summarizeTemperature(rows), [rows])
  const meta: RouteMeta = {
    unitName: search.unit.name,
    from: search.from,
    to: search.to,
    summary,
    positions: rows.length,
    hasTemp,
  }
  const fileName = (ext: string) => exportFileName('recorrido', [search.unit.name], search.from, search.to, ext)
  // The parent remounts this component on every Generar (key), so a new or identical result starts at page 1
  const [requestedPage, setRequestedPage] = useState(1)
  const pageInfo = paginate(rows.length, requestedPage)
  const section = useRef<HTMLElement>(null)
  const setPage = (page: number) => {
    setRequestedPage(page)
    section.current?.scrollIntoView({ block: 'start' })
  }
  // Only the visible page is geocoded; a stable slice per page keeps re-renders from restarting the lookups
  const shown = useMemo(() => rows.slice(pageInfo.start, pageInfo.end), [rows, pageInfo.start, pageInfo.end])
  useVisibleAddresses(shown)

  // Exports look up every address of the rows they carry first; a failed lookup keeps lat/lon
  const [lookup, setLookup] = useState<{ done: number; total: number } | null>(null)
  const abort = useRef<AbortController | null>(null)
  const [degraded, setDegraded] = useState<number | null>(null)
  const withAddresses = async (list: RouteRow[]): Promise<RouteRow[] | null> => {
    // A second export replaces the first one instead of overwriting its controller
    abort.current?.abort()
    const controller = new AbortController()
    abort.current = controller
    setDegraded(null)
    try {
      await resolveAddresses(coordsToLookup(list), {
        priority: 'high',
        signal: controller.signal,
        onProgress: (done, total) => setLookup({ done, total }),
      })
      const full = applyAddresses(list, addressCache)
      setDegraded(countWithoutAddress(list, addressCache) || null)
      return full
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return null
      throw e
    } finally {
      if (abort.current === controller) {
        abort.current = null
        setLookup(null)
      }
    }
  }
  useEffect(() => () => abort.current?.abort(), [])

  const temp = (v: number | undefined) => (v === undefined ? '—' : `${tempText(v)} °C`)

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
        <Stat label="Posiciones" value={rows.length.toLocaleString('es-AR')} />
        {hasTemp && (
          <>
            <Stat label="Temp. mín" value={temp(summary?.min)} />
            <Stat label="Temp. máx" value={temp(summary?.max)} />
            <Stat label="Temp. promedio" value={temp(summary?.avg)} />
          </>
        )}
      </div>
      {hasTemp && !summary && (
        <p role="status" className="glass rounded-2xl p-3 text-sm text-muted">
          El sensor de temperatura no reportó lecturas en este período.
        </p>
      )}

      {degraded !== null && (
        <p role="status" className="glass rounded-2xl p-3 text-sm text-muted">
          {degraded.toLocaleString('es-AR')} {degraded === 1 ? 'posición quedó' : 'posiciones quedaron'} con coordenadas porque no se pudo obtener la dirección.
        </p>
      )}

      <section ref={section} className="glass overflow-hidden rounded-2xl">
        <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2">
          <h3 className="eyebrow min-w-0 flex-1 truncate">Recorrido · {search.unit.name}</h3>
          {rows.length > PDF_MAX_ROWS && <p className="w-full text-xs text-muted sm:w-auto">{pdfLimitNote(rows.length)}</p>}
          {lookup && (
            <>
              <span role="status" className="data text-xs text-muted">
                Buscando direcciones {lookup.done}/{lookup.total}…
              </span>
              <Button variant="outline" size="sm" onClick={() => abort.current?.abort()}>
                Cancelar
              </Button>
            </>
          )}
          <ExportButtons
            onXlsx={async () => {
              const full = await withAddresses(rows)
              if (full) await downloadXlsx(fileName('xlsx'), routeSheets(meta, full))
            }}
            onPdf={async () => {
              const capped = capForPdf(rows).rows
              const full = await withAddresses(capped)
              if (!full) return
              const { downloadRoutePdf } = await import('./pdf')
              await downloadRoutePdf({ meta, rows: full, total: rows.length, fileName: fileName('pdf') })
            }}
          />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm" aria-label={`Recorrido de ${search.unit.name}`}>
            <thead>
              <tr className="eyebrow text-left">
                {routeHead(hasTemp).map((h, i) => (
                  <Th key={h} className={cn((i === 1 || (hasTemp && i === 2)) && 'text-right')}>
                    {h}
                  </Th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id} className="border-t border-line hover:bg-hover">
                  <Td className="data">{formatDateTime(r.time)}</Td>
                  <Td className="data text-right">{speedText(r.speedKmh)}</Td>
                  {hasTemp && <Td className={cn('data text-right', r.temp === null && 'text-faint')}>{tempText(r.temp)}</Td>}
                  <Td>{ignitionText(r.ignition)}</Td>
                  <AddressCell row={r} />
                  <Td>{r.event}</Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {pageInfo.totalPages > 1 && (
          <nav aria-label="Paginación" className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2">
            <div className="space-y-0.5">
              <p className="text-xs text-muted">
                Mostrando {pageInfo.from.toLocaleString('es-AR')}–{pageInfo.to.toLocaleString('es-AR')} de {rows.length.toLocaleString('es-AR')}{' '}
                posiciones
              </p>
              <p className="text-xs text-muted">
                {rows.length > PDF_MAX_ROWS ? 'El Excel incluye' : 'Las exportaciones incluyen'} las {rows.length.toLocaleString('es-AR')} posiciones
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" aria-label="Página anterior" disabled={pageInfo.page <= 1} onClick={() => setPage(pageInfo.page - 1)}>
                <ChevronLeft className="size-4" aria-hidden />
              </Button>
              <span className="data text-xs text-muted" aria-live="polite">
                Página {pageInfo.page.toLocaleString('es-AR')} de {pageInfo.totalPages.toLocaleString('es-AR')}
              </span>
              <Button
                variant="outline"
                size="sm"
                aria-label="Página siguiente"
                disabled={pageInfo.page >= pageInfo.totalPages}
                onClick={() => setPage(pageInfo.page + 1)}
              >
                <ChevronRight className="size-4" aria-hidden />
              </Button>
            </div>
          </nav>
        )}
        {hasTemp && (
          <p className="border-t border-line px-4 py-2 text-xs text-muted">
            Temperatura de la fuente configurada en la unidad (por defecto, sensor 1); las lecturas fuera de rango figuran como "{EMPTY_TEMP}".
          </p>
        )}
      </section>
    </div>
  )
}
