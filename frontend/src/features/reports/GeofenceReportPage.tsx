import { useQuery } from '@tanstack/react-query'
import { Search } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { api } from '@/api'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { GEOFENCE_ALERT_RULES } from '@/features/geofences/hooks'
import { ALL_UNITS, unitsInTarget, useGeofences, useGroups } from '@/features/live/useCatalog'
import { UnitSelect } from '@/features/live/UnitSelect'
import { useUnitRows } from '@/features/live/useUnitRows'
import { dayjs, formatDateTime, formatDuration } from '@/lib/format'
import { cn } from '@/lib/utils'
import { downloadCsv } from './csv'
import { downloadXlsx, xlsxDateTime, xlsxDuration } from './excel'
import { Empty, ExportButtons, Field, ReportTabs, Stat, Td, Th } from './ui'
import { toVisits, totalsByGeofence, type GeofenceTotals, type Visit } from './visits'

const INPUT_FORMAT = 'YYYY-MM-DDTHH:mm'
const MAX_DAYS = 31
/** Filas del detalle que se dibujan; el CSV lleva todas */
const MAX_ROWS = 1000

const PRESETS = [
  { label: 'Hoy', range: () => [dayjs().startOf('day'), dayjs()] },
  { label: 'Ayer', range: () => [dayjs().subtract(1, 'day').startOf('day'), dayjs().startOf('day')] },
  { label: 'Últimos 7 días', range: () => [dayjs().subtract(7, 'day').startOf('day'), dayjs()] },
  { label: 'Últimos 30 días', range: () => [dayjs().subtract(30, 'day').startOf('day'), dayjs()] },
] as const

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

  const [from, setFrom] = useState(dayjs().subtract(7, 'day').startOf('day').format(INPUT_FORMAT))
  const [to, setTo] = useState(dayjs().format(INPUT_FORMAT))
  const [geofence, setGeofence] = useState('all')
  const [units, setUnits] = useState(ALL_UNITS)
  const [search, setSearch] = useState<ReportSearch | null>(null)

  const rangeError = (() => {
    const f = dayjs(from)
    const t = dayjs(to)
    if (!f.isValid() || !t.isValid()) return 'Fechas no válidas.'
    if (!t.isAfter(f)) return 'La fecha "hasta" debe ser posterior a "desde".'
    if (t.diff(f, 'day', true) > MAX_DAYS) return `El rango máximo es de ${MAX_DAYS} días.`
    return null
  })()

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
      const events = await api.getFleetEvents(unitIds, f, t, GEOFENCE_ALERT_RULES.map((r) => r.type))
      const filtered =
        search!.geofence === 'all' ? events : events.filter((e) => e.geofenceId === Number(search!.geofence))
      return toVisits(filtered, f, t)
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
  const names = {
    unit: (id: number) => unitName.get(id) ?? `Unidad ${id}`,
    geofence: (id: number) => geofenceName.get(id) ?? `Geocerca eliminada (${id})`,
  }

  const sortedGeofences = useMemo(
    () => [...(geofences ?? [])].sort((a, b) => a.name.localeCompare(b.name, 'es', { numeric: true })),
    [geofences],
  )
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

          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button
                type="button"
                key={p.label}
                className="rounded-full border border-line bg-elevated px-2.5 py-1 text-xs font-medium text-muted transition-colors hover:border-brand/40 hover:text-brand"
                onClick={() => {
                  const [f, t] = p.range()
                  setFrom(f.format(INPUT_FORMAT))
                  setTo(t.format(INPUT_FORMAT))
                }}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1.2fr_1.2fr_auto] lg:items-end">
            <Field label="Desde" htmlFor="r-from">
              <Input id="r-from" type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} />
            </Field>
            <Field label="Hasta" htmlFor="r-to">
              <Input id="r-to" type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} />
            </Field>
            <Field label="Geocerca" htmlFor="r-geofence">
              <Select id="r-geofence" value={geofence} onChange={(e) => setGeofence(e.target.value)}>
                <option value="all">Todas las geocercas</option>
                {sortedGeofences.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Unidades" htmlFor="r-group">
              <UnitSelect id="r-group" value={units} onChange={setUnits} groups all />
            </Field>
            <Button type="submit" disabled={!!rangeError || report.isFetching}>
              {report.isFetching ? <Spinner className="text-current" /> : <Search />}
              Generar
            </Button>
          </div>
          {rangeError && <p className="text-xs text-red-400">{rangeError}</p>}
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
          <Empty>No se pudo generar el reporte: {report.error.message}</Empty>
        ) : report.data.length === 0 ? (
          <Empty>Sin entradas ni salidas en ese período.</Empty>
        ) : (
          <Results visits={report.data} names={names} search={search} />
        )}
      </div>
    </div>
  )
}

interface Names {
  unit: (id: number) => string
  geofence: (id: number) => string
}

function Results({ visits, names, search }: { visits: Visit[]; names: Names; search: ReportSearch }) {
  const totals = useMemo(() => totalsByGeofence(visits), [visits])
  const totalMs = visits.reduce((t, v) => t + v.durationMs, 0)
  const units = new Set(visits.map((v) => v.unitId)).size

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        <Stat label="Visitas" value={visits.length.toLocaleString('es-AR')} />
        <Stat label="Unidades" value={units.toLocaleString('es-AR')} />
        <Stat label="Tiempo adentro" value={formatDuration(totalMs)} />
      </div>

      {totals.length > 1 && (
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
          <h3 className="eyebrow flex-1">Detalle</h3>
          <ExportButtons
            onCsv={() => downloadGeofenceCsv(visits, names, search)}
            onXlsx={() => downloadGeofenceXlsx(visits, totals, names, search)}
          />
        </div>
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
              {visits.slice(0, MAX_ROWS).map((v, i) => (
                <tr key={i} className="border-t border-line hover:bg-hover">
                  <Td className="font-medium">{names.unit(v.unitId)}</Td>
                  <Td>{names.geofence(v.geofenceId)}</Td>
                  <Td className={cn('data', !v.enter && 'text-faint')}>
                    {v.enter ? formatDateTime(v.enter) : 'Antes del período'}
                  </Td>
                  <Td className={cn('data', !v.exit && 'text-green-400')}>
                    {v.exit ? formatDateTime(v.exit) : 'Sigue adentro'}
                  </Td>
                  <Td className="data text-right" title={!v.enter || !v.exit ? 'Al menos' : undefined}>
                    {!v.enter || !v.exit ? '≥ ' : ''}
                    {formatDuration(v.durationMs)}
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {visits.length > MAX_ROWS && (
          <p className="border-t border-line px-4 py-2 text-xs text-muted">
            Se muestran {MAX_ROWS} de {visits.length.toLocaleString('es-AR')} visitas. El CSV las incluye todas.
          </p>
        )}
      </section>
    </div>
  )
}

const reportFileName = (search: ReportSearch, ext: string) =>
  `geocercas_${dayjs(search.from).format('YYYYMMDD')}-${dayjs(search.to).format('YYYYMMDD')}.${ext}`

function downloadGeofenceXlsx(visits: Visit[], totals: GeofenceTotals[], names: Names, search: ReportSearch) {
  return downloadXlsx(reportFileName(search, 'xlsx'), [
    {
      name: 'Detalle',
      columns: [
        { header: 'Unidad', width: 24 },
        { header: 'Geocerca', width: 26 },
        { header: 'Entrada', width: 20 },
        { header: 'Salida', width: 20 },
        { header: 'Duración', width: 12 },
        { header: 'Duración parcial', width: 16 },
      ],
      rows: visits.map((v) => [
        names.unit(v.unitId),
        names.geofence(v.geofenceId),
        v.enter ? xlsxDateTime(v.enter) : 'Antes del período',
        v.exit ? xlsxDateTime(v.exit) : 'Sigue adentro',
        xlsxDuration(v.durationMs),
        // Si falta la entrada o la salida, la duración es un mínimo
        !v.enter || !v.exit ? 'Sí' : 'No',
      ]),
    },
    {
      name: 'Por geocerca',
      columns: [
        { header: 'Geocerca', width: 26 },
        { header: 'Visitas', width: 10 },
        { header: 'Unidades', width: 10 },
        { header: 'Tiempo adentro', width: 14 },
      ],
      rows: totals.map((t) => [names.geofence(t.geofenceId), t.visits, t.units, xlsxDuration(t.durationMs)]),
    },
  ])
}

function downloadGeofenceCsv(visits: Visit[], names: Names, search: ReportSearch) {
  downloadCsv(reportFileName(search, 'csv'), [
    ['Unidad', 'Geocerca', 'Entrada', 'Salida', 'Duración (min)'],
    ...visits.map((v) => [
      names.unit(v.unitId),
      names.geofence(v.geofenceId),
      v.enter ? formatDateTime(v.enter) : 'Antes del período',
      v.exit ? formatDateTime(v.exit) : 'Sigue adentro',
      String(Math.round(v.durationMs / 60_000)),
    ]),
  ])
}
