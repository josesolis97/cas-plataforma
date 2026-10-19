import { useQuery } from '@tanstack/react-query'
import { Activity, Crosshair, ExternalLink, History, KeyRound, MapPin, Pencil, Share2, X } from 'lucide-react'
import { createElement, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { api, type DailySummary, type Position, type Unit, type UnitSummary } from '@/api'
import { Compass, FuelGauge, SpeedGauge, TempGauge } from '@/components/Gauges'
import { StateBadge, UnitAvatar } from '@/components/StateBadge'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { toCategory } from '@/lib/categories'
import {
  dayjs,
  formatAgo,
  formatCoords,
  formatCourse,
  formatDateTime,
  formatDistance,
  formatDuration,
  formatSpeed,
} from '@/lib/format'
import type { UnitState } from '@/lib/status'
import { cn } from '@/lib/utils'
import { useSession } from '@/features/auth/hooks'
import { CameraSection } from '@/features/media/CameraSection'
import { formatKm } from '@/features/odometer/partial'
import { TripMeter } from '@/features/odometer/TripMeter'
import { ShareDialog } from '@/features/share/ShareDialog'
import {
  courseLabel,
  extraReading,
  extraSlots,
  fuelReading,
  hoursReading,
  odometerReading,
  speedReading,
  statusReading,
  tempReading,
} from './gaugeConfig'
import { GaugeEditor } from './GaugeEditor'
import { colorClasses, type SensorColor } from './sensorColors'
import { sensorViews } from './sensorConfig'
import { sensorIcon } from './sensorIcons'
import { SensorEditor } from './SensorEditor'
import { SensorGrid } from './SensorGrid'
import { UnitEventsSection } from './UnitEventsSection'
import { UnitFleetSection } from './UnitFleetSection'
import { useAddress } from './useAddress'

interface Props {
  unit: Unit
  position: Position | undefined
  state: UnitState
  follow: boolean
  onToggleFollow: () => void
  onClose: () => void
}

export function UnitPanel({ unit, position, state, follow, onToggleFollow, onClose }: Props) {
  const category = toCategory(unit.category)
  const [sharing, setSharing] = useState(false)

  return (
    <aside className="glass flex max-h-full animate-fade-in flex-col overflow-hidden rounded-2xl">
      <header className="flex items-start gap-3 border-b border-line p-4">
        <UnitAvatar state={state} category={category} className="size-11 rounded-2xl" />
        <div className="min-w-0 flex-1 space-y-1.5">
          <h2 className="truncate text-base font-semibold leading-tight">{unit.name}</h2>
          <div className="flex flex-wrap items-center gap-2">
            <StateBadge state={state} />
            <span className="data text-[11px] text-faint" title={formatDateTime(position?.time ?? unit.lastUpdate)}>
              {formatAgo(position?.time ?? unit.lastUpdate)}
            </span>
          </div>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          className="md:max-lg:size-10"
          onClick={() => setSharing(true)}
          title="Compartir ubicación"
        >
          <Share2 />
        </Button>
        <Button variant="ghost" size="icon-sm" className="md:max-lg:size-10" onClick={onClose} title="Cerrar">
          <X />
        </Button>
      </header>
      {sharing && <ShareDialog initialTarget={String(unit.id)} onClose={() => setSharing(false)} />}

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {position ? (
          <>
            <Instruments unit={unit} position={position} />

            <CameraSection unit={unit} position={position} />

            <Mileage unit={unit} position={position} />

            <Address position={position} />

            <div className="flex gap-2">
              <Button variant={follow ? 'default' : 'outline'} size="sm" className="flex-1" onClick={onToggleFollow}>
                <Crosshair />
                {follow ? 'Siguiendo' : 'Seguir'}
              </Button>
              <Link
                to={`/history?unit=${unit.id}`}
                className="inline-flex h-8 flex-1 items-center justify-center gap-2 rounded-lg border border-line bg-elevated px-3 text-xs font-medium transition-colors hover:border-line-strong hover:bg-hover [&_svg]:size-4"
              >
                <History />
                Historial
              </Link>
            </div>

            <Sensors unit={unit} position={position} />
          </>
        ) : (
          <p className="rounded-xl border border-line bg-elevated p-3 text-sm text-muted">
            Esta unidad todavía no reportó posición.
          </p>
        )}

        <UnitFleetSection unit={unit} />

        <UnitEventsSection unitId={unit.id} />

        {position && <Attributes attributes={position.attributes} />}
      </div>
    </aside>
  )
}

/** Botón "Personalizar" de un bloque (solo administradores) */
function EditButton({ onClick, title }: { onClick: () => void; title: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-center gap-1 text-[11px] text-faint transition-colors hover:text-brand [&_svg]:size-3"
      title={title}
    >
      <Pencil />
      Personalizar
    </button>
  )
}

/** Velocímetro, rumbo, indicadores, combustible y temperatura, con la configuración de la unidad */
function Instruments({ unit, position }: { unit: Unit; position: Position }) {
  const admin = useSession().data?.admin ?? false
  const [editing, setEditing] = useState(false)
  if (editing) {
    return (
      <GaugeEditor
        unit={unit}
        position={position}
        slots={['speed', 'course', 'status', 'fuel', 'temp']}
        extras
        title="instrumentos"
        onClose={() => setEditing(false)}
      />
    )
  }

  const speed = speedReading(unit, position)
  const course = courseLabel(unit)
  const status = statusReading(unit, position)
  const indicators = [
    ...(status ? [status] : []),
    ...extraSlots(unit.attributes).map((slot) => extraReading(unit, position, slot)),
  ]
  const fuel = fuelReading(unit, position)
  const temp = tempReading(unit, position)
  const side = course !== null || indicators.length > 0

  return (
    <div className="rounded-2xl border border-line bg-elevated p-3">
      {admin && (
        <div className="-mt-0.5 mb-1 flex justify-end">
          <EditButton onClick={() => setEditing(true)} title="Agregar, quitar y configurar los instrumentos" />
        </div>
      )}
      {(speed || side) && (
        <div className="flex items-center gap-3">
          {speed && <SpeedGauge speed={speed.kmh} max={speed.max} color={speed.color} />}
          {side && (
            // Sin velocímetro, los indicadores usan todo el ancho en dos columnas
            <div className={cn('grid flex-1 gap-2.5', speed ? 'grid-cols-1' : 'grid-cols-2')}>
              {course !== null && (
                <div className="flex items-center gap-2.5">
                  <Compass course={position.course} className="size-10 shrink-0" />
                  <div className="leading-tight">
                    <div className="eyebrow">{course}</div>
                    <div className="data text-sm font-semibold">
                      {Math.round(position.course)}° {formatCourse(position.course)}
                    </div>
                  </div>
                </div>
              )}
              {indicators.map((r) => (
                <Indicator
                  key={r.slot}
                  icon={
                    r.icon
                      ? createElement(sensorIcon('analog', r.icon, r.active))
                      : r.slot === 'status'
                        ? <KeyRound />
                        : <Activity />
                  }
                  label={r.label}
                  value={r.text}
                  color={r.color}
                />
              ))}
            </div>
          )}
        </div>
      )}
      {(fuel || temp) && (
        // Uno debajo del otro: a media columna las escalas no entran
        <div className={cn('space-y-3', (speed || side) && 'mt-3 border-t border-line pt-3')}>
          {fuel && (
            <FuelGauge
              percent={fuel.percent}
              liters={fuel.liters}
              capacity={fuel.capacity}
              label={fuel.label}
              color={fuel.color}
            />
          )}
          {temp && <TempGauge celsius={temp.celsius} label={temp.label} min={temp.min} max={temp.max} />}
        </div>
      )}
      {!speed && !side && !fuel && !temp && (
        <p className="text-xs text-muted">Todos los instrumentos están ocultos.</p>
      )}
    </div>
  )
}

function Address({ position }: { position: Position }) {
  const { address, loading, error, retry } = useAddress(position)

  return (
    <div className="flex items-start gap-3 rounded-xl border border-line bg-elevated p-3 text-sm">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand/10 text-brand">
        <MapPin className="size-4" />
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        {address ? (
          <p className="leading-snug">{address}</p>
        ) : loading ? (
          <p className="flex items-center gap-2 text-muted">
            <Spinner className="size-3.5" />
            Buscando dirección…
          </p>
        ) : error ? (
          <button className="font-medium text-brand hover:underline" onClick={retry}>
            No se pudo obtener la dirección. Reintentar
          </button>
        ) : (
          <p className="text-muted">Dirección no disponible</p>
        )}
        <a
          href={`https://www.google.com/maps?q=${position.lat},${position.lng}`}
          target="_blank"
          rel="noreferrer"
          className="data flex w-fit items-center gap-1 text-[11px] text-faint hover:text-fg"
        >
          {formatCoords(position.lat, position.lng)}
          <ExternalLink className="size-3" />
        </a>
      </div>
    </div>
  )
}

/** Odómetro total y recorrido de hoy / últimos 7 días (reporte resumen de Traccar) */
function Mileage({ unit, position }: { unit: Unit; position: Position }) {
  const unitId = unit.id
  const admin = useSession().data?.admin ?? false
  const [editing, setEditing] = useState(false)
  // Una sola consulta (resumen diario de 7 días) para "hoy" y "7 días"
  const daily = useQuery({
    queryKey: ['summary', unitId, 'daily7'],
    queryFn: () => api.getDailySummary(unitId, dayjs().startOf('day').subtract(6, 'day').toDate(), new Date()),
    staleTime: 60_000,
    refetchInterval: 2 * 60_000,
  })
  const startOfToday = dayjs().startOf('day')
  const today = mergeSummaries(daily.data?.filter((d) => !dayjs(d.day).isBefore(startOfToday)))
  const week = mergeSummaries(daily.data)

  const odometer = odometerReading(unit, position)
  const hours = hoursReading(unit, position)
  const km = (summary: UnitSummary | null) =>
    daily.isPending ? <Spinner className="size-3.5" /> : summary ? formatDistance(summary.distanceKm) : '—'

  if (editing) {
    return (
      <GaugeEditor
        unit={unit}
        position={position}
        slots={['odometer', 'hours']}
        title="kilometraje"
        onClose={() => setEditing(false)}
      />
    )
  }

  return (
    <section className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="eyebrow">Kilometraje</h3>
        {admin && <EditButton onClick={() => setEditing(true)} title="Fuente y nombre del odómetro y las horas de motor" />}
      </div>
      <div className="rounded-2xl border border-line bg-elevated p-3">
        <div className="flex items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand/10 text-brand [&_svg]:size-5">
            {createElement(sensorIcon('distance', odometer.icon, null))}
          </span>
          <div className="min-w-0 flex-1 leading-tight">
            <div className="eyebrow">{odometer.label}</div>
            <div className="data text-2xl font-semibold tracking-tight">
              {odometer.km !== null ? formatKm(odometer.km) : '—'}
            </div>
          </div>
          {odometer.source && (
            <span className="data rounded-md border border-line px-1.5 py-0.5 text-[10px] uppercase text-faint">
              {odometer.source === 'device' ? 'Equipo' : odometer.source === 'gps' ? 'GPS' : odometer.source}
            </span>
          )}
        </div>

        <div className={cn('mt-3 grid gap-2 border-t border-line pt-3', hours ? 'grid-cols-3' : 'grid-cols-2')}>
          <Stat label="Hoy" value={km(today)} />
          <Stat label="7 días" value={km(week)} />
          {hours && (
            <Stat
              label={hours.ms === null && today ? 'Motor hoy' : hours.label}
              value={
                hours.ms !== null ? formatEngineHours(hours.ms) : today ? formatDuration(today.engineHoursMs) : '—'
              }
            />
          )}
        </div>

        {today && today.distanceKm > 0 && (
          <div className="data mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-faint">
            <span>Vel. máx. hoy {formatSpeed(today.maxSpeedKmh)}</span>
            <span>Promedio {formatSpeed(today.averageSpeedKmh)}</span>
            {today.spentFuelLiters !== null && <span>Combustible {today.spentFuelLiters.toFixed(1)} l</span>}
          </div>
        )}

        <TripMeter deviceId={unitId} unitName={unit.name} />
      </div>
    </section>
  )
}

/** Pocas horas con minutos ("2 h 38 min"); muchas, solo horas ("4.523 h") */
const formatEngineHours = (ms: number) =>
  ms < 100 * 3_600_000 ? formatDuration(ms) : `${Math.round(ms / 3_600_000).toLocaleString('es-AR')} h`

function mergeSummaries(days: DailySummary[] | undefined): UnitSummary | null {
  if (!days) return null
  const fuel = days.reduce((t, d) => t + (d.spentFuelLiters ?? 0), 0)
  return {
    distanceKm: days.reduce((t, d) => t + d.distanceKm, 0),
    maxSpeedKmh: Math.max(0, ...days.map((d) => d.maxSpeedKmh)),
    averageSpeedKmh: days.at(-1)?.averageSpeedKmh ?? 0,
    engineHoursMs: days.reduce((t, d) => t + d.engineHoursMs, 0),
    spentFuelLiters: fuel > 0 ? fuel : null,
  }
}

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="eyebrow">{label}</div>
      <div className="data mt-0.5 truncate text-sm font-semibold">{value}</div>
    </div>
  )
}

/** Todos los sensores que informa el equipo; cambia según el modelo y la configuración */
function Sensors({ unit, position }: { unit: Unit; position: Position }) {
  const admin = useSession().data?.admin ?? false
  const [editing, setEditing] = useState(false)
  if (editing) return <SensorEditor unit={unit} position={position} onClose={() => setEditing(false)} />

  const views = sensorViews(unit.attributes, position)
  const visible = views.filter((v) => !v.config.hidden)
  const hidden = views.length - visible.length
  // El administrador ve la sección aunque no haya sensores, para poder agregar uno
  if (visible.length === 0 && !admin) return null
  return (
    <section className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="eyebrow">
          Sensores · {visible.length}
          {admin && hidden > 0 && <span className="normal-case tracking-normal"> ({hidden} ocultos)</span>}
        </h3>
        {admin && (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="flex items-center gap-1 text-[11px] text-faint transition-colors hover:text-brand [&_svg]:size-3"
            title="Cambiar nombres, íconos y textos de los sensores de esta unidad"
          >
            <Pencil />
            Personalizar
          </button>
        )}
      </div>
      {visible.length > 0 ? (
        <SensorGrid views={visible} />
      ) : (
        <p className="rounded-xl border border-line bg-elevated p-3 text-xs text-muted">
          No hay sensores para mostrar. Con «Personalizar» podés agregar uno.
        </p>
      )}
    </section>
  )
}

function Attributes({ attributes }: { attributes: Record<string, unknown> }) {
  const entries = Object.entries(attributes)
  if (entries.length === 0) return null
  return (
    <details className="group rounded-xl border border-line bg-elevated">
      <summary className="eyebrow cursor-pointer list-none px-3 py-2.5 hover:!text-fg">
        Telemetría cruda · {entries.length}
      </summary>
      <dl className="data grid grid-cols-[auto_1fr] border-t border-line p-1.5 text-[11px]">
        {entries.map(([k, v]) => (
          <Row key={k} label={k} value={String(v)} />
        ))}
      </dl>
    </details>
  )
}

function Indicator({
  icon,
  label,
  value,
  color,
}: {
  icon: ReactNode
  label: string
  value: string
  /** Color del estado actual; null = sin color */
  color: SensorColor | null
}) {
  const c = colorClasses(color)
  return (
    <div className="flex items-center gap-2.5">
      <span
        className={cn(
          'flex size-10 shrink-0 items-center justify-center rounded-full border border-line text-faint [&_svg]:size-4',
          c.badge,
        )}
        style={c.hex ? { boxShadow: `0 0 14px -4px ${c.hex}` } : undefined}
      >
        {icon}
      </span>
      <div className="leading-tight">
        <div className="eyebrow">{label}</div>
        <div className={cn('text-sm font-semibold', c.text)}>{value}</div>
      </div>
    </div>
  )
}

/** Fila de telemetría: fondo alternado (cebra) para seguir cada nombre con su valor */
function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="col-span-2 grid grid-cols-subgrid gap-x-4 rounded-md px-1.5 py-1 odd:bg-white/[0.05] hover:!bg-brand/10">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 break-words text-right">{value}</dd>
    </div>
  )
}
