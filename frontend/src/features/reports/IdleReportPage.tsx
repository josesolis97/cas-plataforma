import { useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, MapPin } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { fieldClass } from '@/components/ui/input'
import { useSession } from '@/features/auth/hooks'
import { useGroups } from '@/features/live/useCatalog'
import { useUnitRows } from '@/features/live/useUnitRows'
import { fetchIdle, type IdleEpisode, type IdleReport } from '@/features/odometer/service'
import { errorText } from '@/lib/errors'
import { formatDuration } from '@/lib/format'
import { cn } from '@/lib/utils'
import { addressCache, coordKey, coordsToLookup, resolveAddresses } from './addresses'
import { downloadXlsx } from './excel'
import { exportFileName } from './fileName'
import { GenerateButton, RangeError, RangeFields } from './form'
import {
  dayHeader,
  dayLabel,
  defaultIdleRange,
  defaultMinMinutes,
  formatHm,
  groupUnitIds,
  hoursText,
  IDLE_MIN_OPTIONS,
  idleByDay,
  idleDaily,
  idleEpisodes,
  idleGroups,
  idleRangeError,
  idleSheets,
  idleTotals,
  mapsUrl,
  pendingDevices,
  pendingNotice,
  type IdleDaily,
  type IdleDay,
} from './idleRows'
import { paginate } from './pagination'
import { Empty, ExportButtons, Field, ReportTabs, Stat, SubTabs, Td, Th } from './ui'

type Tab = 'episodes' | 'days' | 'summary'

const TABS: { id: Tab; label: string }[] = [
  { id: 'episodes', label: 'Episodios' },
  { id: 'days', label: 'Por día' },
  { id: 'summary', label: 'Resumen' },
]

interface IdleQuery {
  groupId: number
  unitIds: number[]
  from: string
  to: string
}

/** Ralentí: cuánto tiempo estuvo cada vehículo detenido con el motor encendido, solo para los grupos que lo tienen activado */
export function IdleReportPage() {
  const groups = useGroups()
  const enabled = useMemo(() => idleGroups(groups.data ?? []), [groups.data])
  const admin = useSession().data?.admin ?? false
  const rows = useUnitRows()
  const initial = useMemo(() => defaultIdleRange(), [])
  const [groupChoice, setGroupChoice] = useState<number | null>(null)
  const [from, setFrom] = useState(initial.from)
  const [to, setTo] = useState(initial.to)
  const [minChoice, setMinChoice] = useState<number | null>(null)
  const [search, setSearch] = useState<IdleQuery | null>(null)
  const [tab, setTab] = useState<Tab>('episodes')

  // Sin elección explícita, el primer grupo activado y el mínimo de ese grupo
  const group = enabled.find((g) => g.id === groupChoice) ?? enabled[0]
  const minMinutes = minChoice ?? defaultMinMinutes(group?.idleMinutes)
  const error = idleRangeError(from, to)
  const report = useQuery({
    queryKey: ['idle', search?.unitIds.join(','), search?.from, search?.to],
    queryFn: () => fetchIdle(search!.unitIds, search!.from, search!.to),
    enabled: search !== null && search.unitIds.length > 0,
    staleTime: 60_000,
  })
  const unitName = useMemo(() => new Map(rows.map((r) => [r.unit.id, r.unit.name])), [rows])
  const deviceName = (id: number) => unitName.get(id) ?? `Unidad ${id}`

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (error || !group) return
    setSearch({ groupId: group.id, unitIds: groupUnitIds(group.id, groups.data ?? [], rows.map((r) => r.unit)), from, to })
  }

  if (groups.isPending) {
    return (
      <Page>
        <Empty>
          <Spinner />
        </Empty>
      </Page>
    )
  }
  if (groups.isError) {
    return (
      <Page>
        <Empty>No se pudieron cargar los grupos: {errorText(groups.error)}</Empty>
      </Page>
    )
  }
  if (!group) {
    return (
      <Page>
        <Empty>
          Ningún grupo tiene activado el control de ralentí.{' '}
          {admin ? (
            <>
              Activalo en{' '}
              <Link to="/fleet?tab=grupos" className="font-medium text-brand hover:underline">
                Flota → Grupos
              </Link>
              .
            </>
          ) : (
            'Lo activa un administrador.'
          )}
        </Empty>
      </Page>
    )
  }

  const searchedGroup = search ? (enabled.find((g) => g.id === search.groupId)?.name ?? 'Grupo') : ''
  return (
    <Page>
      <form onSubmit={submit} className="glass space-y-3 rounded-2xl p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-base font-semibold">Ralentí</h2>
          <p className="text-xs text-muted">Tiempo detenido con el motor encendido. Días cerrados: hoy no se incluye.</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1.2fr_1fr_1fr_0.8fr_auto] lg:items-end">
          <Field label="Grupo" htmlFor="i-group">
            <select
              id="i-group"
              className={fieldClass}
              value={group.id}
              onChange={(e) => {
                setGroupChoice(Number(e.target.value))
                setMinChoice(null)
              }}
            >
              {enabled.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </Field>
          <RangeFields idPrefix="i" type="date" from={from} to={to} onFrom={setFrom} onTo={setTo} />
          <Field label="Mínimo" htmlFor="i-min">
            <select id="i-min" className={fieldClass} value={minMinutes} onChange={(e) => setMinChoice(Number(e.target.value))}>
              {IDLE_MIN_OPTIONS.map((m) => (
                <option key={m} value={m}>
                  {m} min
                </option>
              ))}
            </select>
          </Field>
          <GenerateButton disabled={!!error} busy={report.isFetching} />
        </div>
        <RangeError message={error} />
      </form>

      {!search ? (
        <Empty>Elegí el grupo y el período, y generá el reporte.</Empty>
      ) : search.unitIds.length === 0 ? (
        <Empty>Ese grupo no tiene vehículos.</Empty>
      ) : report.isPending ? (
        <Empty>
          <Spinner />
        </Empty>
      ) : report.isError ? (
        <Empty>No se pudo generar el reporte: {errorText(report.error)}</Empty>
      ) : (
        <Results
          report={report.data}
          search={search}
          minMinutes={minMinutes}
          groupName={searchedGroup}
          tab={tab}
          onTab={setTab}
          deviceName={deviceName}
        />
      )}
    </Page>
  )
}

function Page({ children }: { children: ReactNode }) {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl space-y-4 p-3 sm:p-5">
        <ReportTabs />
        {children}
      </div>
    </div>
  )
}

interface ResultsProps {
  report: IdleReport
  search: IdleQuery
  minMinutes: number
  groupName: string
  tab: Tab
  onTab: (t: Tab) => void
  deviceName: (id: number) => string
}

function Results({ report, search, minMinutes, groupName, tab, onTab, deviceName }: ResultsProps) {
  const episodes = useMemo(() => idleEpisodes(report.episodes, minMinutes), [report.episodes, minMinutes])
  const last = report.lastClosedDate
  const daily = useMemo(() => (last ? idleDaily(episodes, search.from, last) : null), [episodes, search.from, last])
  const pendingText = pendingNotice(pendingDevices(report.devices, report.closedDays), search.from)
  const notice = pendingText && (
    <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
      {pendingText}
    </p>
  )
  if (!last || !daily) return <Empty>El período elegido todavía no tiene días cerrados: el día de hoy se calcula a la noche.</Empty>
  if (episodes.length === 0) {
    return (
      <div className="space-y-3">
        {notice}
        <Empty>No hubo ralentí de {minMinutes} min o más en ese período.</Empty>
      </div>
    )
  }
  return (
    <Tables
      key={`${search.groupId}|${search.from}|${search.to}|${minMinutes}`}
      {...{ episodes, daily, minMinutes, tab, onTab, deviceName, notice, groupName }}
      fileName={exportFileName('ralenti', [groupName], search.from, last, 'xlsx')}
    />
  )
}

interface TablesProps {
  episodes: IdleEpisode[]
  daily: IdleDaily
  minMinutes: number
  groupName: string
  tab: Tab
  onTab: (t: Tab) => void
  deviceName: (id: number) => string
  notice: ReactNode
  fileName: string
}

const addressOf = (e: IdleEpisode) => addressCache.get(coordKey(e.lat, e.lng)) ?? null
const toCoords = (episodes: IdleEpisode[]) => coordsToLookup(episodes.map((e) => ({ lat: e.lat, lng: e.lng, address: null })))

function Tables({ episodes, daily, minMinutes, groupName, tab, onTab, deviceName, notice, fileName }: TablesProps) {
  const totals = idleTotals(episodes)
  // Los más largos primero: es lo que se busca
  const longest = useMemo(() => [...episodes].sort((a, b) => b.durationMs - a.durationMs), [episodes])
  const days = useMemo(() => idleByDay(episodes), [episodes])
  const top = daily.rows[0]

  // El Excel busca antes las direcciones que falten; lo que no se encuentra queda como "Sin dirección"
  const [lookup, setLookup] = useState<{ done: number; total: number } | null>(null)
  const [missing, setMissing] = useState(0)
  const abort = useRef<AbortController | null>(null)
  useEffect(() => () => abort.current?.abort(), [])
  const exportXlsx = async () => {
    abort.current?.abort()
    const controller = new AbortController()
    abort.current = controller
    setMissing(0)
    try {
      await resolveAddresses(toCoords(episodes), {
        priority: 'high',
        signal: controller.signal,
        onProgress: (done, total) => setLookup({ done, total }),
      })
      setMissing(episodes.filter((e) => !addressOf(e)).length)
      await downloadXlsx(fileName, idleSheets(episodes, daily, deviceName, addressOf))
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) throw e
    } finally {
      if (abort.current === controller) {
        abort.current = null
        setLookup(null)
      }
    }
  }

  return (
    <div className="space-y-4">
      {notice}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
        <Stat label="Tiempo en ralentí" value={formatDuration(totals.idleMs)} />
        <Stat label="Veces" value={totals.episodes.toLocaleString('es-AR')} />
        <Stat label="Vehículos" value={totals.units.toLocaleString('es-AR')} />
        <div className="glass min-w-0 rounded-2xl p-3 sm:p-4">
          <div className="eyebrow">El que más tuvo</div>
          <div className="mt-1 truncate text-base font-semibold sm:text-lg" title={top && deviceName(top.unitId)}>
            {top ? deviceName(top.unitId) : '—'}
          </div>
          {top && <div className="data text-xs text-muted">{formatDuration(top.total)}</div>}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SubTabs tabs={TABS} value={tab} onChange={onTab} />
        <div className="flex flex-wrap items-center gap-3">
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
          <ExportButtons onXlsx={exportXlsx} />
        </div>
      </div>
      {missing > 0 && (
        <p role="status" className="glass rounded-2xl p-3 text-sm text-muted">
          En el Excel, {missing.toLocaleString('es-AR')} {missing === 1 ? 'episodio quedó' : 'episodios quedaron'} sin dirección porque no se pudo obtener.
        </p>
      )}
      {tab === 'episodes' ? (
        <EpisodesTable episodes={longest} deviceName={deviceName} title={`${groupName} · ralentí de ${minMinutes} min o más, los más largos primero`} />
      ) : tab === 'days' ? (
        <DaysTable days={days} deviceName={deviceName} title={`${groupName} · cada vehículo, día por día`} />
      ) : (
        <SummaryTable daily={daily} deviceName={deviceName} title={`${groupName} · horas:minutos en ralentí por día`} />
      )}
    </div>
  )
}

/** Busca las direcciones de los episodios en pantalla, de a poco; al cambiar de página se cancela lo pendiente */
function useVisibleAddresses(episodes: IdleEpisode[]) {
  const [, setTick] = useState(0)
  const [settled, setSettled] = useState<IdleEpisode[] | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    resolveAddresses(toCoords(episodes), { signal: controller.signal, onResolved: () => setTick((t) => t + 1) })
      .then(() => setSettled(episodes))
      .catch(() => {})
    return () => controller.abort()
  }, [episodes])
  return settled !== episodes
}

/** Dirección con enlace al mapa. Nunca muestra coordenadas: sin dirección queda solo el enlace */
function AddressCell({ episode, busy }: { episode: IdleEpisode; busy: boolean }) {
  const address = addressOf(episode)
  const waiting = !address && busy && !addressCache.has(coordKey(episode.lat, episode.lng))
  return (
    <Td className="min-w-64 max-w-md whitespace-normal">
      <a
        href={mapsUrl(episode)}
        target="_blank"
        rel="noreferrer"
        title="Ver en el mapa"
        className={cn('inline-flex items-start gap-1.5 hover:text-brand hover:underline', !address && 'text-muted')}
      >
        <MapPin className="mt-0.5 size-3.5 shrink-0 text-brand" aria-hidden />
        {address ?? (waiting ? 'Buscando dirección…' : 'Sin dirección, ver en el mapa')}
      </a>
    </Td>
  )
}

/** Tarjeta con la tabla y el paginado */
function PagedTable<T>({ title, noun, rows, head, children }: { title: string; noun: string; rows: T[]; head: ReactNode; children: (shown: T[]) => ReactNode }) {
  const [requested, setRequested] = useState(1)
  const section = useRef<HTMLElement>(null)
  const p = paginate(rows.length, requested)
  // Porción estable por página: si cambiara en cada render, se reiniciaría la búsqueda de direcciones
  const shown = useMemo(() => rows.slice(p.start, p.end), [rows, p.start, p.end])
  const go = (page: number) => {
    setRequested(page)
    section.current?.scrollIntoView({ block: 'start' })
  }
  return (
    <section ref={section} className="glass overflow-hidden rounded-2xl">
      <h3 className="eyebrow border-b border-line px-4 py-2.5">{title}</h3>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="eyebrow text-left">{head}</tr>
          </thead>
          {children(shown)}
        </table>
      </div>
      {p.totalPages > 1 && (
        <nav aria-label="Paginación" className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2">
          <p className="text-xs text-muted">
            Mostrando {p.from.toLocaleString('es-AR')}–{p.to.toLocaleString('es-AR')} de {rows.length.toLocaleString('es-AR')} {noun}
          </p>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" aria-label="Página anterior" disabled={p.page <= 1} onClick={() => go(p.page - 1)}>
              <ChevronLeft className="size-4" aria-hidden />
            </Button>
            <span className="data text-xs text-muted" aria-live="polite">
              Página {p.page} de {p.totalPages}
            </span>
            <Button variant="outline" size="sm" aria-label="Página siguiente" disabled={p.page >= p.totalPages} onClick={() => go(p.page + 1)}>
              <ChevronRight className="size-4" aria-hidden />
            </Button>
          </div>
        </nav>
      )}
    </section>
  )
}

function EpisodesTable({ episodes, deviceName, title }: { episodes: IdleEpisode[]; deviceName: (id: number) => string; title: string }) {
  return (
    <PagedTable
      title={title}
      noun="episodios"
      rows={episodes}
      head={
        <>
          <Th>Vehículo</Th>
          <Th>Día</Th>
          <Th>Horario</Th>
          <Th className="text-right">Tiempo</Th>
          <Th>Dirección</Th>
        </>
      }
    >
      {(shown) => <EpisodeRows episodes={shown} deviceName={deviceName} />}
    </PagedTable>
  )
}

function EpisodeRows({ episodes, deviceName }: { episodes: IdleEpisode[]; deviceName: (id: number) => string }) {
  const busy = useVisibleAddresses(episodes)
  return (
    <tbody>
      {episodes.map((e) => (
        <tr key={`${e.deviceId}-${e.startedAt}`} className="border-t border-line align-top hover:bg-hover">
          <Td className="font-medium">{deviceName(e.deviceId)}</Td>
          <Td className="data">{dayLabel(e.date)}</Td>
          <Td className="data">{hoursText(e)}</Td>
          <Td className="data text-right font-semibold">{formatDuration(e.durationMs)}</Td>
          <AddressCell episode={e} busy={busy} />
        </tr>
      ))}
    </tbody>
  )
}

function DaysTable({ days, deviceName, title }: { days: IdleDay[]; deviceName: (id: number) => string; title: string }) {
  return (
    <PagedTable
      title={title}
      noun="filas"
      rows={days}
      head={
        <>
          <Th>Día</Th>
          <Th>Vehículo</Th>
          <Th className="text-right">Veces</Th>
          <Th className="text-right">Tiempo total</Th>
          <Th className="text-right">El más largo</Th>
          <Th>Dirección del más largo</Th>
        </>
      }
    >
      {(shown) => <DayRows days={shown} deviceName={deviceName} />}
    </PagedTable>
  )
}

function DayRows({ days, deviceName }: { days: IdleDay[]; deviceName: (id: number) => string }) {
  const places = useMemo(() => days.map((d) => d.longest), [days])
  const busy = useVisibleAddresses(places)
  return (
    <tbody>
      {days.map((d, i) => (
        // Una línea más marcada separa un día del siguiente
        <tr
          key={`${d.date}-${d.unitId}`}
          className={cn('border-t align-top hover:bg-hover', i > 0 && days[i - 1].date !== d.date ? 'border-line-strong' : 'border-line')}
        >
          <Td className="data">{dayLabel(d.date)}</Td>
          <Td className="font-medium">{deviceName(d.unitId)}</Td>
          <Td className="data text-right">{d.count}</Td>
          <Td className="data text-right font-semibold">{formatDuration(d.totalMs)}</Td>
          <Td className="data text-right">{formatDuration(d.longest.durationMs)}</Td>
          <AddressCell episode={d.longest} busy={busy} />
        </tr>
      ))}
    </tbody>
  )
}

function SummaryTable({ daily, deviceName, title }: { daily: IdleDaily; deviceName: (id: number) => string; title: string }) {
  return (
    <section className="glass overflow-hidden rounded-2xl">
      <h3 className="eyebrow border-b border-line px-4 py-2.5">{title}</h3>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="eyebrow text-left">
              <Th>Vehículo</Th>
              {daily.dates.map((d) => (
                <Th key={d} className="text-right">
                  {dayHeader(d)}
                </Th>
              ))}
              <Th className="text-right">Total</Th>
            </tr>
          </thead>
          <tbody>
            {daily.rows.map((r) => (
              <tr key={r.unitId} className="border-t border-line hover:bg-hover">
                <Td className="font-medium">{deviceName(r.unitId)}</Td>
                {r.cells.map((ms, i) => (
                  <Td key={daily.dates[i]} className={cn('data text-right', ms === 0 && 'text-faint')}>
                    {ms === 0 ? '—' : formatHm(ms)}
                  </Td>
                ))}
                <Td className="data text-right font-semibold">{formatHm(r.total)}</Td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-line-strong font-semibold">
              <Td>Total</Td>
              {daily.totals.map((ms, i) => (
                <Td key={daily.dates[i]} className="data text-right">
                  {formatHm(ms)}
                </Td>
              ))}
              <Td className="data text-right">{formatHm(daily.total)}</Td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="border-t border-line px-4 py-2 text-xs text-muted">Una detención que cruza la medianoche suma en los dos días.</p>
    </section>
  )
}
