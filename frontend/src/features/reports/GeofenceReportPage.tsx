import { useQuery } from '@tanstack/react-query'
import { useMemo, useState, type FormEvent } from 'react'
import { api, type UnitEvent } from '@/api'
import { GEOFENCE_ALERT_RULES } from '@/features/geofences/hooks'
import { Spinner } from '@/components/Spinner'
import {
  ALL_UNITS,
  GROUP_PREFIX,
  unitsInTarget,
  useGeofences,
  useGroupNames,
  useGroups,
} from '@/features/live/useCatalog'
import { Combobox } from '@/components/Combobox'
import { Select } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { UnitSelect } from '@/features/live/UnitSelect'
import { geofenceOptions } from './geofenceOptions'
import { useUnitRows } from '@/features/live/useUnitRows'
import { errorText } from '@/lib/errors'
import { dayjs, formatDuration } from '@/lib/format'
import { cn } from '@/lib/utils'
import { downloadCsv } from './csv'
import { downloadXlsx } from './excel'
import { exportFileName, geofenceFileName, scopeFileName } from './fileName'
import { GeofenceByUnit } from './GeofenceByUnit'
import { GenerateButton, PeriodPresets, RangeError, RangeFields } from './form'
import { DATETIME_FORMAT, rangeProblem, type PeriodPreset } from './period'
import { Empty, ExportButtons, Field, ReportTabs, Stat, SubTabs, Td, Th } from './ui'
import { DEFAULT_MIN_STAY_MS, applyMinStay, insideMs, toStays, totalsByGeofence, type GeofenceTotals, type Stay } from './intervals'
import {
  GEOFENCE_TOTALS_CSV_HEADER,
  STAYS_CSV_HEADER,
  durationText,
  entryText,
  exitText,
  geofenceTotalsCsvRows,
  geofenceTotalsXlsxRows,
  staysCsvRows,
  staysXlsxRows,
  stayNames,
  type StayNames,
} from './intervalsExport'

const MAX_DAYS = 31
/** Filas del cronológico que se dibujan; el CSV y el Excel llevan todas */
const MAX_ROWS = 1000

const PRESETS: PeriodPreset[] = [
  { label: 'Hoy', range: (now) => [now.startOf('day'), now] },
  { label: 'Ayer', range: (now) => [now.subtract(1, 'day').startOf('day'), now.startOf('day')] },
  { label: 'Últimos 7 días', range: (now) => [now.subtract(7, 'day').startOf('day'), now] },
  { label: 'Últimos 30 días', range: (now) => [now.subtract(30, 'day').startOf('day'), now] },
]

interface ReportSearch {
  from: string
  to: string
  /** "all" o id de geocerca */
  geofence: string
  /** "all", "group:<id>" (incluye subgrupos) o id de unidad */
  units: string
}

export function GeofenceReportPage() {
  const rows = useUnitRows()
  const geofences = useGeofences().data
  const groups = useGroups().data
  const groupNames = useGroupNames(groups)

  const [from, setFrom] = useState(dayjs().subtract(7, 'day').startOf('day').format(DATETIME_FORMAT))
  const [to, setTo] = useState(dayjs().format(DATETIME_FORMAT))
  const [geofence, setGeofence] = useState('all')
  const [units, setUnits] = useState(ALL_UNITS)
  const [search, setSearch] = useState<ReportSearch | null>(null)

  const rangeError = rangeProblem(from, to, MAX_DAYS)

  const groupById = useMemo(() => new Map((groups ?? []).map((g) => [g.id, g])), [groups])
  const unitIds = useMemo(() => {
    if (!search) return []
    return unitsInTarget(
      rows.map((r) => r.unit),
      search.units,
      groupById,
    ).map((u) => u.id)
    // Las unidades se fijan al generar el reporte
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search])

  const report = useQuery({
    queryKey: ['geofence-report', search, unitIds],
    queryFn: async () => {
      const f = dayjs(search!.from).toDate()
      const t = dayjs(search!.to).toDate()
      // Un grupo va en un solo pedido; "todas" y una unidad, por ids de unidad
      const target = search!.units.startsWith(GROUP_PREFIX)
        ? { groupId: Number(search!.units.slice(GROUP_PREFIX.length)) }
        : unitIds
      const events = await api.getFleetEvents(
        target,
        f,
        t,
        GEOFENCE_ALERT_RULES.map((r) => r.type),
      )
      const filtered =
        search!.geofence === 'all' ? events : events.filter((e) => e.geofenceId === Number(search!.geofence))
      return { events: filtered, from: f, to: t }
    },
    enabled: !!search && unitIds.length > 0,
    staleTime: 5 * 60_000,
  })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!rangeError) setSearch({ from, to, geofence, units })
  }

  const unitName = useMemo(() => new Map(rows.map((r) => [r.unit.id, r.unit.name])), [rows])
  const geofenceName = useMemo(() => new Map((geofences ?? []).map((g) => [g.id, g.name])), [geofences])
  // Alcance y geocerca van en el nombre del archivo, como en Entradas y Km
  const fileScope = !search
    ? ''
    : scopeFileName(
        search.units === ALL_UNITS
          ? { kind: 'fleet' }
          : search.units.startsWith(GROUP_PREFIX)
            ? { kind: 'group', name: groupNames.get(Number(search.units.slice(GROUP_PREFIX.length))) }
            : { kind: 'unit', name: unitName.get(Number(search.units)) },
      )
  const fileGeofence = !search
    ? ''
    : geofenceFileName(search.geofence === 'all' ? 'all' : 'single', geofenceName.get(Number(search.geofence)))
  const fileName = (ext: string, report = 'geocercas') =>
    search ? exportFileName(report, [fileScope, fileGeofence], search.from, search.to, ext) : ''
  // Con identidad estable, las vistas que dependen de los nombres no recalculan en cada render
  const names = useMemo(() => stayNames(unitName, geofenceName), [unitName, geofenceName])

  const sortedGeofences = useMemo(
    () => [...(geofences ?? [])].sort((a, b) => a.name.localeCompare(b.name, 'es', { numeric: true })),
    [geofences],
  )
  const geofenceChoices = useMemo(() => geofenceOptions(sortedGeofences), [sortedGeofences])
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl space-y-4 p-3 sm:p-5">
        <ReportTabs />
        <form onSubmit={submit} className="glass space-y-3 rounded-2xl p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-base font-semibold">Visitas a geocercas</h2>
            <p className="text-xs text-muted">
              Solo registra las unidades que tenían la geocerca asignada en ese momento.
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

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1.2fr_1.2fr_auto] lg:items-end">
            <RangeFields idPrefix="r" from={from} to={to} onFrom={setFrom} onTo={setTo} />
            <Field label="Geocerca" htmlFor="r-geofence">
              <Combobox id="r-geofence" value={geofence} onChange={setGeofence} groups={geofenceChoices} placeholder="Elegí una geocerca…" />
            </Field>
            <Field label="Unidades" htmlFor="r-group">
              <UnitSelect id="r-group" value={units} onChange={setUnits} groups all />
            </Field>
            <GenerateButton disabled={!!rangeError} busy={report.isFetching} />
          </div>
          <RangeError message={rangeError} />
        </form>

        {!search ? (
          <Empty>Elegí el período y generá el reporte.</Empty>
        ) : unitIds.length === 0 ? (
          <Empty>No hay unidades en ese grupo.</Empty>
        ) : report.isPending ? (
          <Empty>
            <Spinner />
          </Empty>
        ) : report.isError ? (
          <Empty>No se pudo generar el reporte: {errorText(report.error)}</Empty>
        ) : (
          <Results
            events={report.data.events}
            from={report.data.from}
            to={report.data.to}
            names={names}
            fileName={fileName}
          />
        )}
      </div>
    </div>
  )
}

const MIN_STAY_OPTIONS = [0, 1, 2, 5, 10]

type View = 'chrono' | 'unit' | 'summary'

// El cronológico es lo que muestra el servidor: es la vista por defecto para que los números coincidan
const VIEWS: { id: View; label: string }[] = [
  { id: 'chrono', label: 'Cronológico' },
  { id: 'unit', label: 'Por unidad' },
  { id: 'summary', label: 'Resumen' },
]

interface ResultsProps {
  events: UnitEvent[]
  from: Date
  to: Date
  names: StayNames
  fileName: (ext: string, report?: string) => string
}

function Results({ events, from, to, names, fileName }: ResultsProps) {
  const all = useMemo(() => toStays(events, from, to), [events, from, to])
  // "Solo visitas completas" deja lo mismo que informa el servidor: sin las que tocan un borde del período
  const [onlyComplete, setOnlyComplete] = useState(false)
  const stays = useMemo(() => (onlyComplete ? all.filter((s) => s.complete) : all), [all, onlyComplete])
  // La duración mínima es de Resumen y Por unidad, que siempre coinciden; el cronológico no la usa
  const [minStayMs, setMinStayMs] = useState(DEFAULT_MIN_STAY_MS)
  const filtered = useMemo(() => applyMinStay(stays, minStayMs), [stays, minStayMs])
  const totals = useMemo(() => totalsByGeofence(filtered), [filtered])
  const totalMs = useMemo(() => insideMs(filtered, from, to), [filtered, from, to])
  const units = new Set(filtered.map((s) => s.unitId)).size
  // Las vistas salen de los mismos datos: cambiar de una a otra no vuelve a consultar
  const [view, setView] = useState<View>('chrono')

  if (all.length === 0) return <Empty>Sin entradas ni salidas en ese período.</Empty>

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SubTabs tabs={VIEWS} value={view} onChange={setView} />
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-muted">
            <Switch checked={onlyComplete} onChange={() => setOnlyComplete((v) => !v)} aria-label="Solo visitas completas" title="Oculta las estadías que empezaron antes del período o siguen adentro" />
            Solo visitas completas
          </label>
          {view !== 'chrono' && (
            <label className="flex items-center gap-2 text-xs text-muted">
              Duración mínima
              <Select
                aria-label="Duración mínima"
                value={minStayMs}
                onChange={(e) => setMinStayMs(Number(e.target.value))}
                className="w-auto"
              >
                {MIN_STAY_OPTIONS.map((m) => (
                  <option key={m} value={m * 60_000}>
                    {m === 0 ? 'Mostrar todas' : `${m} min`}
                  </option>
                ))}
              </Select>
            </label>
          )}
          {view === 'chrono' && (
            <ExportButtons
              onCsv={() => downloadCsv(fileName('csv'), [STAYS_CSV_HEADER, ...staysCsvRows(stays, names)])}
              onXlsx={() => downloadStaysXlsx(stays, totalsByGeofence(stays), names, fileName('xlsx'))}
            />
          )}
          {view === 'summary' && (
            <ExportButtons
              onCsv={() =>
                downloadCsv(fileName('csv', 'geocercas-resumen'), [
                  GEOFENCE_TOTALS_CSV_HEADER,
                  ...geofenceTotalsCsvRows(totals, names),
                ])
              }
              onXlsx={() => downloadTotalsXlsx(totals, names, fileName('xlsx', 'geocercas-resumen'))}
            />
          )}
        </div>
      </div>

      {stays.length === 0 && <Empty>Sin visitas completas en ese período.</Empty>}
      {stays.length > 0 && view !== 'chrono' && filtered.length === 0 && (
        <Empty>Sin estadías de esa duración en el período.</Empty>
      )}

      {filtered.length > 0 && view === 'unit' && (
        <GeofenceByUnit
          stays={all}
          minStayMs={minStayMs}
          onlyComplete={onlyComplete}
          from={from}
          to={to}
          names={names}
          fileName={(ext) => fileName(ext, 'geocercas-por-unidad')}
        />
      )}

      {filtered.length > 0 && view === 'summary' && (
        <>
          <div className="grid grid-cols-3 gap-2 sm:gap-3">
            <Stat label="Visitas" value={filtered.length.toLocaleString('es-AR')} />
            <Stat label="Unidades" value={units.toLocaleString('es-AR')} />
            <Stat label="Adentro (sin solapar)" value={`${filtered.some((s) => !s.complete) ? '≥ ' : ''}${formatDuration(totalMs)}`} />
          </div>

          <section className="glass overflow-hidden rounded-2xl">
            <h3 className="eyebrow border-b border-line px-4 py-2.5">Por geocerca</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="eyebrow text-left">
                    <Th>Geocerca</Th>
                    <Th className="text-right">Visitas</Th>
                    <Th className="text-right">Unidades</Th>
                    <Th className="text-right">Tiempo adentro</Th>
                  </tr>
                </thead>
                <tbody>
                  {totals.map((t) => (
                    <tr key={t.geofenceId} className="border-t border-line">
                      <Td className="font-medium">{names.geofence(t.geofenceId)}</Td>
                      <Td className="data text-right">{t.visits}</Td>
                      <Td className="data text-right">{t.units}</Td>
                      <Td className="data text-right">
                        {t.partial ? '≥ ' : ''}
                        {formatDuration(t.durationMs)}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {stays.length > 0 && view === 'chrono' && (
        <section className="glass overflow-hidden rounded-2xl">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="eyebrow text-left">
                  <Th>Unidad</Th>
                  <Th>Geocerca</Th>
                  <Th>Entrada</Th>
                  <Th>Salida</Th>
                  <Th className="text-right">Duración</Th>
                </tr>
              </thead>
              <tbody>
                {stays.slice(0, MAX_ROWS).map((s, i) => (
                  <tr key={i} className="border-t border-line hover:bg-hover">
                    <Td className="font-medium">{names.unit(s.unitId)}</Td>
                    <Td>{names.geofence(s.geofenceId)}</Td>
                    <Td className={cn('data', s.beforePeriod && 'text-faint')}>{entryText(s)}</Td>
                    <Td className={cn('data', s.stillInside && 'text-green-400')}>{exitText(s)}</Td>
                    <Td className="data text-right" title={s.complete ? undefined : 'Al menos'}>
                      {durationText(s)}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {stays.length > MAX_ROWS && (
            <p className="border-t border-line px-4 py-2 text-xs text-muted">
              Se muestran {MAX_ROWS} de {stays.length.toLocaleString('es-AR')} visitas. El CSV y el Excel las incluyen
              todas.
            </p>
          )}
        </section>
      )}
    </div>
  )
}

const TOTALS_SHEET = {
  name: 'Por geocerca',
  columns: [
    { header: 'Geocerca', width: 26 },
    { header: 'Visitas', width: 10 },
    { header: 'Unidades', width: 10 },
    { header: 'Tiempo adentro', width: 14 },
    { header: 'Duración parcial', width: 16 },
  ],
}

function downloadTotalsXlsx(totals: GeofenceTotals[], names: StayNames, file: string) {
  return downloadXlsx(file, [{ ...TOTALS_SHEET, rows: geofenceTotalsXlsxRows(totals, names) }])
}

function downloadStaysXlsx(stays: Stay[], totals: GeofenceTotals[], names: StayNames, file: string) {
  return downloadXlsx(file, [
    {
      name: 'Cronológico',
      columns: [
        { header: 'Unidad', width: 24 },
        { header: 'Geocerca', width: 26 },
        { header: 'Entrada', width: 20 },
        { header: 'Salida', width: 20 },
        { header: 'Duración', width: 12 },
        { header: 'Duración parcial', width: 16 },
      ],
      rows: staysXlsxRows(stays, names),
    },
    { ...TOTALS_SHEET, rows: geofenceTotalsXlsxRows(totals, names) },
  ])
}
