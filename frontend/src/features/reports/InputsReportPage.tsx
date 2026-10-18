import { useQuery } from '@tanstack/react-query'
import { useMemo, useState, type FormEvent } from 'react'
import { api } from '@/api'
import { Spinner } from '@/components/Spinner'
import { GROUP_PREFIX, unitsInTarget, useGroupNames, useGroups } from '@/features/live/useCatalog'
import { UnitSelect } from '@/features/live/UnitSelect'
import { useUnitRows } from '@/features/live/useUnitRows'
import { toActivations, totalsBySensor, type Activation, type SensorTotals } from '@/features/unit/sensorActivity'
import { mapLimit } from '@/lib/async'
import { errorText } from '@/lib/errors'
import { dayjs, formatDateTime, formatDuration } from '@/lib/format'
import { cn } from '@/lib/utils'
import { downloadCsv } from './csv'
import { downloadXlsx, xlsxDateTime, xlsxDuration } from './excel'
import { exportFileName } from './fileName'
import { GenerateButton, PeriodPresets, RangeError, RangeFields } from './form'
import { DATETIME_FORMAT, rangeProblem, type PeriodPreset } from './period'
import { Empty, ExportButtons, Field, ReportTabs, Stat, Td, Th } from './ui'

// Se calcula con todas las posiciones del período, unidad por unidad: un grupo pide muchos
// recorridos a Traccar, por eso admite menos días
const MAX_DAYS_UNIT = 7
const MAX_DAYS_GROUP = 3
/** Recorridos que se piden a Traccar al mismo tiempo */
const PARALLEL = 4
/** Filas del detalle que se dibujan; el CSV lleva todas */
const MAX_ROWS = 1000

const PRESETS: PeriodPreset[] = [
  { label: 'Hoy', range: (now) => [now.startOf('day'), now] },
  { label: 'Ayer', range: (now) => [now.subtract(1, 'day').startOf('day'), now.startOf('day')] },
  { label: 'Últimos 3 días', range: (now) => [now.subtract(3, 'day'), now] },
  { label: 'Últimos 7 días', range: (now) => [now.subtract(7, 'day'), now] },
]

type UnitActivation = Activation & { unitId: number }

interface ReportSearch {
  /** Id de unidad o "group:<id>" */
  target: string
  from: string
  to: string
}

/** Cuándo y cuánto tiempo estuvo activa cada entrada o salida, con los nombres configurados en cada unidad */
export function InputsReportPage() {
  const rows = useUnitRows()
  const groups = useGroups().data
  const groupNames = useGroupNames(groups)
  const [target, setTarget] = useState('')
  const [from, setFrom] = useState(dayjs().startOf('day').format(DATETIME_FORMAT))
  const [to, setTo] = useState(dayjs().format(DATETIME_FORMAT))
  const [search, setSearch] = useState<ReportSearch | null>(null)
  const [progress, setProgress] = useState({ done: 0, total: 0 })

  const isGroup = target.startsWith(GROUP_PREFIX)
  const maxDays = isGroup ? MAX_DAYS_GROUP : MAX_DAYS_UNIT
  const rangeError = rangeProblem(from, to, maxDays, isGroup ? ' para un grupo' : '')

  const groupById = useMemo(() => new Map((groups ?? []).map((g) => [g.id, g])), [groups])
  // Unidades del reporte con sus atributos (nombres de sensores), fijadas al generarlo
  const units = useMemo(() => {
    if (!search) return []
    return unitsInTarget(
      rows.map((r) => r.unit),
      search.target,
      groupById,
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search])

  const report = useQuery({
    queryKey: ['inputs-report', search, units.map((u) => u.id)],
    queryFn: async (): Promise<UnitActivation[]> => {
      const f = dayjs(search!.from).toDate()
      const t = dayjs(search!.to).toDate()
      let done = 0
      setProgress({ done, total: units.length })
      // Cada recorrido se reduce a sus activaciones apenas llega: no se guardan las posiciones
      const perUnit = await mapLimit(units, PARALLEL, async (unit) => {
        const positions = await api.getRoute(unit.id, f, t)
        setProgress({ done: ++done, total: units.length })
        return toActivations(positions, unit.attributes).map((a) => ({ ...a, unitId: unit.id }))
      })
      const time = (a: Activation) => Date.parse(a.start ?? a.end ?? '')
      return perUnit.flat().sort((a, b) => time(b) - time(a))
    },
    enabled: units.length > 0,
    staleTime: 5 * 60_000,
  })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (target && !rangeError) setSearch({ target, from, to })
  }

  const unitName = useMemo(() => new Map(rows.map((r) => [r.unit.id, r.unit.name])), [rows])
  const scopeName = !search
    ? ''
    : search.target.startsWith(GROUP_PREFIX)
      ? `Grupo ${groupNames.get(Number(search.target.slice(GROUP_PREFIX.length))) ?? ''}`
      : (unitName.get(Number(search.target)) ?? '')

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl space-y-4 p-3 sm:p-5">
        <ReportTabs />
        <form onSubmit={submit} className="glass space-y-3 rounded-2xl p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-base font-semibold">Entradas y salidas</h2>
            <p className="text-xs text-muted">
              Con los nombres configurados en cada unidad. Los sensores ocultos no aparecen.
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
            <Field label="Unidad o grupo" htmlFor="i-target">
              <UnitSelect id="i-target" value={target} onChange={setTarget} groups />
            </Field>
            <RangeFields idPrefix="i" from={from} to={to} onFrom={setFrom} onTo={setTo} />
            <GenerateButton disabled={!target || !!rangeError} busy={report.isFetching} />
          </div>
          <RangeError message={rangeError} />
        </form>

        {!search ? (
          <Empty>Elegí una unidad o un grupo y el período, y generá el reporte.</Empty>
        ) : units.length === 0 ? (
          <Empty>No hay unidades en ese grupo.</Empty>
        ) : report.isPending ? (
          <Empty>
            <span className="flex items-center gap-2">
              <Spinner />
              {progress.total > 1 && `Procesando ${progress.done} de ${progress.total} unidades…`}
            </span>
          </Empty>
        ) : report.isError ? (
          <Empty>No se pudo generar el reporte: {errorText(report.error)}</Empty>
        ) : report.data.length === 0 ? (
          <Empty>Ninguna entrada ni salida estuvo activa en ese período.</Empty>
        ) : (
          <Results
            activations={report.data}
            unitName={(id) => unitName.get(id) ?? `Unidad ${id}`}
            scopeName={scopeName}
            search={search}
          />
        )}
      </div>
    </div>
  )
}

interface ResultsProps {
  activations: UnitActivation[]
  unitName: (id: number) => string
  /** Unidad o grupo del reporte, para el título y el nombre del archivo */
  scopeName: string
  search: ReportSearch
}

function Results({ activations, unitName, scopeName, search }: ResultsProps) {
  const totals = useMemo(() => totalsBySensor(activations), [activations])
  const totalMs = activations.reduce((t, a) => t + a.durationMs, 0)
  const unitCount = new Set(activations.map((a) => a.unitId)).size
  const showUnits = search.target.startsWith(GROUP_PREFIX)
  const partial = (a: Activation) => !a.start || !a.end

  return (
    <div className="space-y-4">
      <div className={cn('grid gap-2 sm:gap-3', showUnits ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3')}>
        <Stat label="Activaciones" value={activations.length.toLocaleString('es-AR')} />
        {showUnits && <Stat label="Unidades" value={unitCount.toLocaleString('es-AR')} />}
        <Stat label="Sensores" value={totals.length.toLocaleString('es-AR')} />
        <Stat label="Tiempo activo" value={formatDuration(totalMs)} />
      </div>

      {totals.length > 1 && (
        <section className="glass overflow-hidden rounded-2xl">
          <h3 className="eyebrow border-b border-line px-4 py-2.5">Por sensor</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="eyebrow text-left">
                  <Th>Sensor</Th>
                  <Th>Estado</Th>
                  <Th className="text-right">Veces</Th>
                  {showUnits && <Th className="text-right">Unidades</Th>}
                  <Th className="text-right">Tiempo</Th>
                </tr>
              </thead>
              <tbody>
                {totals.map((t) => (
                  <tr key={`${t.label}:${t.state}`} className="border-t border-line">
                    <Td className="font-medium">{t.label}</Td>
                    <Td className="text-green-400">{t.state}</Td>
                    <Td className="data text-right">{t.activations}</Td>
                    {showUnits && <Td className="data text-right">{t.units}</Td>}
                    <Td className="data text-right">{formatDuration(t.durationMs)}</Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="glass overflow-hidden rounded-2xl">
        <div className="flex items-center gap-3 border-b border-line px-4 py-2">
          <h3 className="eyebrow flex-1 truncate">Detalle · {scopeName}</h3>
          <ExportButtons
            onCsv={() => downloadInputsCsv(activations, unitName, scopeName, search)}
            onXlsx={() => downloadInputsXlsx(activations, totals, unitName, scopeName, search)}
          />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="eyebrow text-left">
                {showUnits && <Th>Unidad</Th>}
                <Th>Sensor</Th>
                <Th>Estado</Th>
                <Th>Desde</Th>
                <Th>Hasta</Th>
                <Th className="text-right">Duración</Th>
              </tr>
            </thead>
            <tbody>
              {activations.slice(0, MAX_ROWS).map((a, i) => (
                <tr key={i} className="border-t border-line hover:bg-hover">
                  {showUnits && <Td className="font-medium">{unitName(a.unitId)}</Td>}
                  <Td className={cn(!showUnits && 'font-medium')}>{a.label}</Td>
                  <Td>{a.state}</Td>
                  <Td className={cn('data', !a.start && 'text-faint')}>
                    {a.start ? formatDateTime(a.start) : 'Antes del período'}
                  </Td>
                  <Td className={cn('data', !a.end && 'text-green-400')}>
                    {a.end ? formatDateTime(a.end) : 'Al final del período'}
                  </Td>
                  <Td className="data text-right" title={partial(a) ? 'Al menos' : undefined}>
                    {partial(a) ? '≥ ' : ''}
                    {formatDuration(a.durationMs)}
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {activations.length > MAX_ROWS && (
          <p className="border-t border-line px-4 py-2 text-xs text-muted">
            Se muestran {MAX_ROWS} de {activations.length.toLocaleString('es-AR')} activaciones. El CSV las incluye
            todas.
          </p>
        )}
      </section>
    </div>
  )
}

const reportFileName = (scopeName: string, search: ReportSearch, ext: string) =>
  exportFileName('entradas', [scopeName], search.from, search.to, ext)

function downloadInputsXlsx(
  activations: UnitActivation[],
  totals: SensorTotals[],
  unitName: (id: number) => string,
  scopeName: string,
  search: ReportSearch,
) {
  return downloadXlsx(reportFileName(scopeName, search, 'xlsx'), [
    {
      name: 'Detalle',
      columns: [
        { header: 'Unidad', width: 24 },
        { header: 'Sensor', width: 22 },
        { header: 'Estado', width: 14 },
        { header: 'Desde', width: 20 },
        { header: 'Hasta', width: 20 },
        { header: 'Duración', width: 12 },
        { header: 'Duración parcial', width: 16 },
      ],
      rows: activations.map((a) => [
        unitName(a.unitId),
        a.label,
        a.state,
        a.start ? xlsxDateTime(a.start) : 'Antes del período',
        a.end ? xlsxDateTime(a.end) : 'Al final del período',
        xlsxDuration(a.durationMs),
        // Si falta el inicio o el fin, la duración es un mínimo
        !a.start || !a.end ? 'Sí' : 'No',
      ]),
    },
    {
      name: 'Por sensor',
      columns: [
        { header: 'Sensor', width: 22 },
        { header: 'Estado', width: 14 },
        { header: 'Veces', width: 10 },
        { header: 'Unidades', width: 10 },
        { header: 'Tiempo', width: 12 },
      ],
      rows: totals.map((t) => [t.label, t.state, t.activations, t.units, xlsxDuration(t.durationMs)]),
    },
  ])
}

function downloadInputsCsv(
  activations: UnitActivation[],
  unitName: (id: number) => string,
  scopeName: string,
  search: ReportSearch,
) {
  downloadCsv(
    reportFileName(scopeName, search, 'csv'),
    [
      ['Unidad', 'Sensor', 'Estado', 'Desde', 'Hasta', 'Duración (min)'],
      ...activations.map((a) => [
        unitName(a.unitId),
        a.label,
        a.state,
        a.start ? formatDateTime(a.start) : 'Antes del período',
        a.end ? formatDateTime(a.end) : 'Al final del período',
        String(Math.round(a.durationMs / 60_000)),
      ]),
    ],
  )
}
