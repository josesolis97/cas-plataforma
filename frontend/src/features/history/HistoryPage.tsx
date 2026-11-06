import { useQuery } from '@tanstack/react-query'
import { Pause, Play, Route, Search } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router'
import { api, type Position } from '@/api'
import { MapCanvas } from '@/components/map/MapCanvas'
import { RouteLayer } from '@/components/map/RouteLayer'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Input, Label } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { useServerInfo } from '@/features/auth/hooks'
import { UnitSelect } from '@/features/live/UnitSelect'
import { useUnitRows } from '@/features/live/useUnitRows'
import {
  dayjs,
  formatCourse,
  formatDateTime,
  formatDistance,
  formatDuration,
  formatSpeed,
  formatTime,
} from '@/lib/format'
import { usePersistentState } from '@/lib/usePersistentState'
import { cn } from '@/lib/utils'
import { sensorChanges, type SensorChange } from '@/features/unit/sensorActivity'
import { visibleSensorViews } from '@/features/unit/sensorConfig'
import { SensorGrid } from '@/features/unit/SensorGrid'
import { colorClasses } from '@/features/unit/sensorColors'
import { sensorIcon } from '@/features/unit/sensorIcons'
import { useAddress } from '@/features/unit/useAddress'
import { hasTemperatureSensor, routeTemperature, summarizeTemperature, temperatureLabel, tempText } from '@/features/unit/temperature'
import { SpeedChart } from './SpeedChart'
import { TempChart } from './TempChart'
import { summarize } from './summary'
import { PLAYBACK_SPEEDS, usePlayback } from './usePlayback'
import { useMatchedRoute } from './useMatchedRoute'

const INPUT_FORMAT = 'YYYY-MM-DDTHH:mm'
const MAX_DAYS = 7
const NO_ATTRIBUTES: Record<string, unknown> = {}

const PRESETS = [
  { label: 'Hoy', range: () => [dayjs().startOf('day'), dayjs()] },
  { label: 'Ayer', range: () => [dayjs().subtract(1, 'day').startOf('day'), dayjs().startOf('day')] },
  { label: 'Últimas 24 h', range: () => [dayjs().subtract(24, 'hour'), dayjs()] },
  { label: 'Últimos 7 días', range: () => [dayjs().subtract(7, 'day'), dayjs()] },
] as const

export function HistoryPage() {
  const server = useServerInfo()
  const rows = useUnitRows()
  const [params, setParams] = useSearchParams()

  // El formulario se precarga desde la URL; la búsqueda se dispara al enviarlo
  const [unitId, setUnitId] = useState(params.get('unit') ?? '')
  const [from, setFrom] = useState(params.get('from') ?? dayjs().startOf('day').format(INPUT_FORMAT))
  const [to, setTo] = useState(params.get('to') ?? dayjs().format(INPUT_FORMAT))

  const search = params.get('from') && params.get('to') && params.get('unit')
    ? { unitId: Number(params.get('unit')), from: dayjs(params.get('from')), to: dayjs(params.get('to')) }
    : null

  const route = useQuery({
    queryKey: ['route', search?.unitId, search?.from.valueOf(), search?.to.valueOf()],
    queryFn: () => api.getRoute(search!.unitId, search!.from.toDate(), search!.to.toDate()),
    enabled: !!search,
    staleTime: 5 * 60_000,
  })
  const positions = useMemo(() => route.data ?? [], [route.data])
  const playback = usePlayback(positions)
  const cursor = positions[playback.index]
  // Ajustar a calles se aplica al instante, sin volver a pedir las posiciones
  const [snap, setSnap] = usePersistentState('history.snapToRoads', true)
  const matched = useMatchedRoute(positions, snap)

  const rangeError = (() => {
    const f = dayjs(from)
    const t = dayjs(to)
    if (!f.isValid() || !t.isValid()) return 'Fechas no válidas.'
    if (!t.isAfter(f)) return 'La fecha "hasta" debe ser posterior a "desde".'
    if (t.diff(f, 'day', true) > MAX_DAYS) return `El rango máximo es de ${MAX_DAYS} días.`
    return null
  })()

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!unitId || rangeError) return
    setParams({ unit: unitId, from, to })
  }

  const center = server.data?.center ?? { lat: -34.6, lng: -58.4 }

  return (
    <div className="relative h-full overflow-hidden">
      {!server.isPending && (
        <MapCanvas
          className="absolute inset-0"
          center={center}
          zoom={server.data?.zoom ?? 12}
          controlsClassName="md:left-[404px] max-md:hidden"
        >
          <RouteLayer positions={positions} cursor={positions.length ? cursor : undefined} matched={matched.data} />
        </MapCanvas>
      )}

      <div className="glass absolute z-20 flex min-h-0 flex-col overflow-y-auto rounded-2xl max-md:inset-x-2 max-md:bottom-2 max-md:max-h-[58%] md:bottom-3 md:left-3 md:top-3 md:w-[380px]">
        <form onSubmit={submit} className="space-y-3 border-b border-line p-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">Historial de recorridos</h2>
            <span className="eyebrow">Replay</span>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="unit">Unidad</Label>
            <UnitSelect id="unit" value={unitId} onChange={setUnitId} />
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
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1.5">
              <Label htmlFor="from">Desde</Label>
              <Input id="from" type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="to">Hasta</Label>
              <Input id="to" type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} />
            </div>
          </div>
          {rangeError && <p className="text-xs text-red-400">{rangeError}</p>}
          <div className="space-y-1">
            <label className="flex items-center gap-2 text-xs text-muted">
              <Switch
                checked={snap}
                onChange={() => setSnap((v) => !v)}
                aria-label="Ajustar a calles"
                title="Dibuja el recorrido sobre las calles en lugar de unir los puntos GPS en línea recta"
              />
              Ajustar a calles
            </label>
            {snap && matched.status === 'loading' && (
              <p role="status" className="data text-[11px] text-faint">
                Ajustando…{matched.progress.total > 0 && ` ${matched.progress.done}/${matched.progress.total}`}
              </p>
            )}
            {snap && matched.status === 'partial' && (
              <p role="status" className="text-[11px] text-faint">
                Ajustado parcialmente ({matched.total - matched.failed} de {matched.total} tramos)
              </p>
            )}
            {snap && matched.status === 'failed' && (
              <p role="status" className="text-[11px] text-faint">
                No se pudo ajustar el recorrido a las calles
              </p>
            )}
          </div>
          <Button type="submit" className="w-full" disabled={!unitId || !!rangeError || route.isFetching}>
            {route.isFetching ? <Spinner className="text-current" /> : <Search />}
            Ver recorrido
          </Button>
        </form>

        <div className="flex-1 p-4">
          {!search ? (
            <Empty>Elegí una unidad y un rango de fechas para ver el recorrido.</Empty>
          ) : route.isPending ? null : route.isError ? (
            <Empty>No se pudo obtener el recorrido.</Empty>
          ) : positions.length === 0 ? (
            <Empty>Sin posiciones en ese rango.</Empty>
          ) : (
            <Results
              positions={positions}
              cursor={cursor}
              playback={playback}
              attributes={rows.find((r) => r.unit.id === search.unitId)?.unit.attributes ?? NO_ATTRIBUTES}
            />
          )}
        </div>
      </div>
    </div>
  )
}

function Results({
  positions,
  cursor,
  playback,
  attributes,
}: {
  positions: Position[]
  cursor: Position
  playback: ReturnType<typeof usePlayback>
  /** Atributos de la unidad: nombres y textos de sus sensores */
  attributes: Record<string, unknown>
}) {
  const summary = useMemo(() => summarize(positions), [positions])
  const changes = useMemo(() => sensorChanges(positions, attributes), [positions, attributes])
  const sensors = visibleSensorViews(attributes, cursor)
  // Temperatura: solo si la unidad tiene sensor (configurado o con lecturas en el recorrido)
  const unitLike = useMemo(() => ({ attributes }), [attributes])
  const hasTemp = useMemo(() => hasTemperatureSensor(unitLike, positions), [unitLike, positions])
  const temps = useMemo(() => (hasTemp ? positions.map((p) => routeTemperature(unitLike, p)) : []), [hasTemp, unitLike, positions])
  const tempSummary = useMemo(() => summarizeTemperature(temps.map((temp) => ({ temp }))), [temps])
  const [chart, setChart] = useState<'speed' | 'temp'>('speed')
  // La dirección del punto actual se pide solo en pausa (durante la reproducción serían cientos de pedidos)
  const { address, loading: addressLoading } = useAddress(cursor, { enabled: !playback.playing })

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2">
        <Stat label="Distancia" value={formatDistance(summary.distanceKm)} />
        <Stat
          label="En movimiento"
          value={formatDuration(summary.movingMs)}
          hint={`Detenido ${formatDuration(Math.max(0, summary.durationMs - summary.movingMs))}`}
        />
        <Stat label="Vel. máxima" value={formatSpeed(summary.maxSpeedKmh)} />
        <Stat label="Vel. promedio" value={formatSpeed(summary.avgMovingSpeedKmh)} />
        {hasTemp && (
          <>
            <Stat
              label="Temp. mín · máx"
              value={tempSummary ? `${tempText(tempSummary.min)} · ${tempText(tempSummary.max)}` : '—'}
              hint={tempSummary ? '°C' : 'Sin lecturas'}
            />
            <Stat label="Temp. promedio" value={tempSummary ? `${tempText(tempSummary.avg)} °C` : '—'} />
          </>
        )}
      </div>

      <div className="space-y-3 rounded-2xl border border-line bg-elevated p-3">
        <div className="flex items-center gap-2">
          <Button size="icon" onClick={playback.toggle} title={playback.playing ? 'Pausar' : 'Reproducir'}>
            {playback.playing ? <Pause /> : <Play />}
          </Button>
          <input
            type="range"
            min={0}
            max={positions.length - 1}
            value={playback.index}
            onChange={(e) => playback.seek(Number(e.target.value))}
            className="h-1.5 flex-1 cursor-pointer accent-[var(--color-brand)]"
            aria-label="Posición de la reproducción"
          />
        </div>
        <div className="flex gap-1">
          {PLAYBACK_SPEEDS.map((s) => (
            <button
              key={s}
              onClick={() => playback.setSpeed(s)}
              className={cn(
                'flex-1 rounded-md py-1 text-xs font-medium',
                s === playback.speed ? 'bg-brand/15 text-brand' : 'bg-hover text-muted hover:text-fg',
              )}
            >
              {s}×
            </button>
          ))}
        </div>
        {hasTemp && (
          <div className="flex gap-1" role="group" aria-label="Perfil">
            {(
              [
                ['speed', 'Velocidad'],
                ['temp', 'Temperatura'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={chart === id}
                onClick={() => setChart(id)}
                className={cn(
                  'flex-1 rounded-md py-1 text-xs font-medium',
                  chart === id ? 'bg-brand/15 text-brand' : 'bg-hover text-muted hover:text-fg',
                )}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {hasTemp && chart === 'temp' ? (
          <TempChart temps={temps} index={playback.index} onSeek={playback.seek} />
        ) : (
          <SpeedChart positions={positions} index={playback.index} onSeek={playback.seek} />
        )}
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted">Hora</dt>
          <dd className="data text-right">{formatDateTime(cursor.time)}</dd>
          <dt className="text-muted">Velocidad</dt>
          <dd className="data text-right">
            {formatSpeed(cursor.speedKmh)} · {formatCourse(cursor.course)}
          </dd>
          {hasTemp && (
            <>
              <dt className="text-muted">Temperatura</dt>
              <dd className="data text-right">{temperatureLabel(temps[playback.index] ?? null)}</dd>
            </>
          )}
          {cursor.ignition !== null && (
            <>
              <dt className="text-muted">Encendido</dt>
              <dd className="text-right">{cursor.ignition ? 'Sí' : 'No'}</dd>
            </>
          )}
          <dt className="text-muted">Dirección</dt>
          <dd className="text-right">
            {address ?? (
              <span className="text-faint">{playback.playing ? 'Pausá para verla' : addressLoading ? 'Buscando…' : '—'}</span>
            )}
          </dd>
          <dt className="text-muted">Punto</dt>
          <dd className="data text-right">
            {playback.index + 1} de {summary.points}
          </dd>
        </dl>
        {sensors.length > 0 && <SensorGrid views={sensors} />}
      </div>

      {changes.length > 0 && <SensorChanges changes={changes} index={playback.index} onSeek={playback.seek} />}
    </div>
  )
}

/** Cambios de entradas y salidas en el recorrido; un clic lleva la reproducción a ese punto */
function SensorChanges({ changes, index, onSeek }: { changes: SensorChange[]; index: number; onSeek: (i: number) => void }) {
  // Si el recorrido abarca varios días, la hora sola no alcanza
  const multiDay = !dayjs(changes[0].time).isSame(changes.at(-1)!.time, 'day')
  const when = (iso: string) => (multiDay ? dayjs(iso).format('DD/MM HH:mm') : formatTime(iso))
  return (
    <section className="space-y-2.5">
      <h3 className="eyebrow">Entradas y salidas · {changes.length} cambios</h3>
      <ul className="max-h-64 space-y-1 overflow-y-auto">
        {changes.map((c) => {
          const { sensor, config, label, active, text, color } = c.view
          const Icon = sensorIcon(sensor.kind, config.icon, active)
          return (
            <li key={`${c.index}-${sensor.key}`}>
              <button
                type="button"
                onClick={() => onSeek(c.index)}
                className={cn(
                  'flex w-full items-center gap-2.5 rounded-lg border border-transparent px-2 py-1.5 text-left text-sm transition-colors hover:bg-hover',
                  c.index === index && 'border-brand/40 bg-brand/10',
                )}
              >
                <span
                  className={cn(
                    'flex size-7 shrink-0 items-center justify-center rounded-lg border border-line text-faint [&_svg]:size-3.5',
                    colorClasses(color).badge,
                  )}
                >
                  <Icon />
                </span>
                <span className="min-w-0 flex-1 truncate">{label}</span>
                <span className={cn('shrink-0 font-semibold text-muted', colorClasses(color).text)}>{text}</span>
                <span className="data shrink-0 text-right text-[11px] text-faint">{when(c.time)}</span>
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-line bg-elevated p-3">
      <div className="eyebrow">{label}</div>
      <div className="data mt-1 text-lg font-semibold">{value}</div>
      {hint && <div className="data mt-0.5 text-[11px] text-faint">{hint}</div>}
    </div>
  )
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 py-8 text-center text-sm text-muted">
      <span className="flex size-12 items-center justify-center rounded-2xl border border-brand/30 bg-brand/10 text-brand shadow-[0_0_30px_-8px_var(--color-brand)]">
        <Route className="size-5" />
      </span>
      {children}
    </div>
  )
}
