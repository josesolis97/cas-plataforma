import { useQuery } from '@tanstack/react-query'
import { Crosshair, History, Pencil, Share2, X } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { api, type DailySummary, type Position, type Unit, type UnitSummary } from '@/api'
import { StateBadge, UnitAvatar } from '@/components/StateBadge'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { toCategory } from '@/lib/categories'
import {
  dayjs,
  formatDateTime,
  formatDistance,
  formatDuration,
  formatLastReport,
  formatSpeed,
} from '@/lib/format'
import { idleMinutesFor } from '@/lib/idle'
import type { UnitState } from '@/lib/status'
import { cn } from '@/lib/utils'
import { useSession } from '@/features/auth/hooks'
import { useGroups } from '@/features/live/useCatalog'
import { CameraSection } from '@/features/media/CameraSection'
import { TripMeter } from '@/features/odometer/TripMeter'
import { ShareDialog } from '@/features/share/ShareDialog'
import { hoursReading } from './gaugeConfig'
import { GaugeEditor } from './GaugeEditor'
import { IdleNotice } from './IdleNotice'
import { IdleTotals } from './IdleTotals'
import { sensorViews } from './sensorConfig'
import { SensorEditor } from './SensorEditor'
import { SensorGrid } from './SensorGrid'
import { UnitEventsSection } from './UnitEventsSection'
import { UnitFleetSection } from './UnitFleetSection'
import { Address, InstrumentsCard, MileageSection } from './UnitReadouts'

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
              {formatLastReport(position?.time ?? unit.lastUpdate)}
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
            <Instruments unit={unit} position={position} state={state} />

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

/** Instrumentos de la unidad; el administrador puede personalizarlos */
function Instruments({ unit, position, state }: { unit: Unit; position: Position; state: UnitState }) {
  const admin = useSession().data?.admin ?? false
  const [editing, setEditing] = useState(false)
  if (editing) {
    return (
      <GaugeEditor
        unit={unit}
        position={position}
        slots={['speed', 'course', 'status', 'fuel', 'temp', 'temp2']}
        extras
        title="instrumentos"
        onClose={() => setEditing(false)}
      />
    )
  }
  return (
    <InstrumentsCard
      unit={unit}
      position={position}
      notice={state === 'idle' && <IdleNotice key={unit.id} unit={unit} position={position} />}
      action={
        admin ? (
          <EditButton onClick={() => setEditing(true)} title="Agregar, quitar y configurar los instrumentos" />
        ) : undefined
      }
    />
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

  const hours = hoursReading(unit, position)
  // Solo los grupos con el control de ralentí tienen historial calculado
  const idleLimit = idleMinutesFor(unit.groupId, useGroups().data)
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
    <MileageSection
      unit={unit}
      position={position}
      action={
        admin ? (
          <EditButton onClick={() => setEditing(true)} title="Fuente y nombre del odómetro y las horas de motor" />
        ) : undefined
      }
    >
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

      {idleLimit !== undefined && <IdleTotals deviceId={unitId} limit={idleLimit} />}

      <TripMeter deviceId={unitId} unitName={unit.name} />
    </MileageSection>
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

/** Fila de telemetría: fondo alternado (cebra) para seguir cada nombre con su valor */
function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="col-span-2 grid grid-cols-subgrid gap-x-4 rounded-md px-1.5 py-1 odd:bg-white/[0.05] hover:!bg-brand/10">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 break-words text-right">{value}</dd>
    </div>
  )
}
