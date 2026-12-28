import { Activity, ExternalLink, KeyRound, MapPin } from 'lucide-react'
import { createElement, type ReactNode } from 'react'
import type { Position, Unit } from '@/api'
import { Compass, FuelGauge, SpeedGauge, TempGauge } from '@/components/Gauges'
import { Spinner } from '@/components/Spinner'
import { formatCoords, formatCourse } from '@/lib/format'
import { cn } from '@/lib/utils'
import { formatKm } from '@/features/odometer/partial'
import {
  courseLabel,
  extraReading,
  extraSlots,
  fuelReading,
  odometerReading,
  speedReading,
  statusReading,
  tempReading,
} from './gaugeConfig'
import { colorClasses, type SensorColor } from './sensorColors'
import { sensorIcon } from './sensorIcons'
import { useAddress } from './useAddress'

/*
 * Bloques de solo lectura del detalle de una unidad. Los usan el panel de la sesión
 * (UnitPanel, que les suma edición y acciones) y la pantalla pública de un link compartido.
 */

interface InstrumentsProps {
  unit: Unit
  position: Position
  /** Solo velocímetro, rumbo y motor (sin indicadores agregados, combustible ni temperatura) */
  basic?: boolean
  /** Contenido alineado a la derecha sobre los instrumentos (por ejemplo "Personalizar") */
  action?: ReactNode
  /** Aviso debajo del velocímetro (por ejemplo el ralentí en curso) */
  notice?: ReactNode
}

/** Velocímetro, rumbo, indicadores, combustible y temperatura, con la configuración de la unidad */
export function InstrumentsCard({ unit, position, basic = false, action, notice }: InstrumentsProps) {
  const speed = speedReading(unit, position)
  const course = courseLabel(unit)
  const status = statusReading(unit, position)
  const indicators = [
    ...(status ? [status] : []),
    ...(basic ? [] : extraSlots(unit.attributes).map((slot) => extraReading(unit, position, slot))),
  ]
  const fuel = basic ? null : fuelReading(unit, position)
  const temp = basic ? null : tempReading(unit, position)
  const temp2 = basic ? null : tempReading(unit, position, 'temp2')
  const side = course !== null || indicators.length > 0

  return (
    <div className="rounded-2xl border border-line bg-elevated p-3">
      {action && <div className="-mt-0.5 mb-1 flex justify-end">{action}</div>}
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
      {notice}
      {(fuel || temp || temp2) && (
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
          {temp2 && <TempGauge celsius={temp2.celsius} label={temp2.label} min={temp2.min} max={temp2.max} />}
        </div>
      )}
      {!speed && !side && !fuel && !temp && !temp2 && (
        <p className="text-xs text-muted">Todos los instrumentos están ocultos.</p>
      )}
    </div>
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

export function Address({ position }: { position: Position }) {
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

interface MileageProps {
  unit: Unit
  position: Position
  /** Contenido alineado a la derecha del título (por ejemplo "Personalizar") */
  action?: ReactNode
  /** Filas extra dentro de la tarjeta, bajo el odómetro (recorrido diario, viajes…) */
  children?: ReactNode
}

/** Odómetro total de la unidad (de la posición); el panel de la sesión le suma recorridos y viajes */
export function MileageSection({ unit, position, action, children }: MileageProps) {
  const odometer = odometerReading(unit, position)
  return (
    <section className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="eyebrow">Kilometraje</h3>
        {action}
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
        {children}
      </div>
    </section>
  )
}
