import { useQuery } from '@tanstack/react-query'
import { useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import { Spinner } from '@/components/Spinner'
import { fieldClass } from '@/components/ui/input'
import { useSession } from '@/features/auth/hooks'
import { useGroups } from '@/features/live/useCatalog'
import { useUnitRows } from '@/features/live/useUnitRows'
import { fetchIdle, type IdleEpisode, type IdleReport } from '@/features/odometer/service'
import { errorText } from '@/lib/errors'
import { formatDateTime, formatDuration } from '@/lib/format'
import { cn } from '@/lib/utils'
import { downloadXlsx } from './excel'
import { exportFileName } from './fileName'
import { GenerateButton, RangeError, RangeFields } from './form'
import {
  dayHeader,
  defaultIdleRange,
  defaultMinMinutes,
  formatHm,
  groupUnitIds,
  IDLE_MIN_OPTIONS,
  idleDaily,
  idleEpisodes,
  idleGroups,
  idleRangeError,
  idleSheets,
  idleTotals,
  mapsUrl,
  pendingDevices,
  placeText,
  type IdleDaily,
} from './idleRows'
import { Empty, ExportButtons, Field, ReportTabs, Stat, SubTabs, Td, Th } from './ui'

type Tab = 'episodes' | 'daily'

const TABS: { id: Tab; label: string }[] = [
  { id: 'episodes', label: 'Episodios' },
  { id: 'daily', label: 'Por vehículo y día' },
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
  const totals = idleTotals(episodes)
  const pending = pendingDevices(report.devices, report.closedDays)
  const notice = pending > 0 && (
    <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
      Todavía se está calculando el historial de {pending} {pending === 1 ? 'vehículo' : 'vehículos'}: se completa solo durante la noche
      (hasta 30 días hacia atrás desde que se activó el grupo).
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
  const fileName = exportFileName('ralenti', [groupName], search.from, last, 'xlsx')
  return (
    <div className="space-y-4">
      {notice}
      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        <Stat label="Episodios" value={totals.episodes.toLocaleString('es-AR')} />
        <Stat label="Motor encendido sin moverse" value={formatDuration(totals.idleMs)} />
        <Stat label="Vehículos" value={totals.units.toLocaleString('es-AR')} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SubTabs tabs={TABS} value={tab} onChange={onTab} />
        <ExportButtons onXlsx={() => downloadXlsx(fileName, idleSheets(episodes, daily, deviceName))} />
      </div>
      {tab === 'episodes' ? (
        <EpisodesTable episodes={episodes} deviceName={deviceName} title={`${groupName} · motor encendido sin moverse, ${minMinutes} min o más`} />
      ) : (
        <DailyTable daily={daily} deviceName={deviceName} title={`${groupName} · horas:minutos de motor encendido sin moverse`} />
      )}
    </div>
  )
}

function EpisodesTable({ episodes, deviceName, title }: { episodes: IdleEpisode[]; deviceName: (id: number) => string; title: string }) {
  // Los más largos primero: es lo que se busca
  const sorted = [...episodes].sort((a, b) => b.durationMs - a.durationMs)
  return (
    <section className="glass overflow-hidden rounded-2xl">
      <h3 className="eyebrow border-b border-line px-4 py-2.5">{title}</h3>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="eyebrow text-left">
              <Th>Vehículo</Th>
              <Th>Inicio</Th>
              <Th>Fin</Th>
              <Th className="text-right">Duración</Th>
              <Th>Lugar</Th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((e) => (
              <tr key={`${e.deviceId}-${e.startedAt}`} className="border-t border-line hover:bg-hover">
                <Td className="font-medium">{deviceName(e.deviceId)}</Td>
                <Td className="data">{formatDateTime(e.startedAt)}</Td>
                <Td className="data">{formatDateTime(e.endedAt)}</Td>
                <Td className="data text-right font-semibold">{formatDuration(e.durationMs)}</Td>
                <Td className="data">
                  <a href={mapsUrl(e)} target="_blank" rel="noreferrer" className="text-brand hover:underline">
                    {placeText(e)}
                  </a>
                </Td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function DailyTable({ daily, deviceName, title }: { daily: IdleDaily; deviceName: (id: number) => string; title: string }) {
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
