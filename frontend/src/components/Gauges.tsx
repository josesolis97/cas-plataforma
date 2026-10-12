import { STATE_META } from '@/lib/status'

const R = 52
const SWEEP = 260 // grados que recorre el arco
const START = 140 // ángulo inicial (0° = derecha, sentido horario)

const polar = (deg: number, r = R) => {
  const a = (deg * Math.PI) / 180
  return [60 + r * Math.cos(a), 60 + r * Math.sin(a)] as const
}

const arc = (from: number, to: number, r = R) => {
  const [x1, y1] = polar(from, r)
  const [x2, y2] = polar(to, r)
  return `M${x1} ${y1} A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x2} ${y2}`
}

/**
 * Velocímetro radial. El color pasa de cian a verde, ámbar y rojo según la velocidad, salvo que
 * la unidad tenga sus propios rangos (color).
 */
export function SpeedGauge({ speed, max = 140, color: custom }: { speed: number; max?: number; color?: string | null }) {
  const ratio = Math.min(1, Math.max(0, speed / max))
  const end = START + SWEEP * ratio
  const color =
    custom ?? (speed > 110 ? '#ef4444' : speed > 80 ? '#f59e0b' : speed > 3 ? STATE_META.moving.color : '#22d3ee')
  const ticks = Array.from({ length: 15 }, (_, i) => START + (SWEEP / 14) * i)

  return (
    <div className="relative size-36">
      <svg viewBox="0 0 120 120" className="size-full">
        <path d={arc(START, START + SWEEP)} fill="none" stroke="rgb(255 255 255 / 0.07)" strokeWidth="8" strokeLinecap="round" />
        {ratio > 0.002 && (
          <path
            d={arc(START, end)}
            fill="none"
            stroke={color}
            strokeWidth="8"
            strokeLinecap="round"
            style={{ filter: `drop-shadow(0 0 6px ${color})`, transition: 'all 0.6s ease' }}
          />
        )}
        {ticks.map((t, i) => {
          const [x1, y1] = polar(t, 40)
          const [x2, y2] = polar(t, i % 7 === 0 ? 34 : 37)
          return <line key={t} x1={x1} y1={y1} x2={x2} y2={y2} stroke="rgb(255 255 255 / 0.18)" strokeWidth="1" />
        })}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center pt-1">
        <span className="data text-4xl font-semibold leading-none" style={{ color: speed > 3 ? color : undefined }}>
          {Math.round(speed)}
        </span>
        <span className="eyebrow mt-1.5">km/h</span>
      </div>
    </div>
  )
}

/** Brújula con aguja que apunta al rumbo */
export function Compass({ course, className }: { course: number; className?: string }) {
  return (
    <svg viewBox="0 0 40 40" className={className}>
      <circle cx="20" cy="20" r="18" fill="none" stroke="rgb(255 255 255 / 0.12)" />
      <text x="20" y="7.5" textAnchor="middle" fontSize="5" fill="rgb(255 255 255 / 0.4)" fontFamily="var(--font-mono)">
        N
      </text>
      <g style={{ transform: `rotate(${course}deg)`, transformOrigin: '20px 20px', transition: 'transform 0.6s ease' }}>
        <path d="M20 9 L24 21 L20 19 L16 21 Z" fill="var(--color-brand)" />
        <path d="M20 31 L23 21 L20 22.5 L17 21 Z" fill="rgb(255 255 255 / 0.25)" />
      </g>
    </svg>
  )
}

const SEGMENTS = 12

const liters = (l: number) => `${l.toLocaleString('es-AR', { maximumFractionDigits: 1 })} L`

/**
 * Nivel de combustible con barra por segmentos. Si el equipo solo informa litros, el % se
 * calcula con la capacidad del tanque; sin capacidad se muestran los litros sin barra.
 */
export function FuelGauge({
  percent,
  liters: l,
  capacity,
  label = 'Combustible',
  color: custom,
}: {
  percent: number | null
  liters: number | null
  capacity?: number | null
  label?: string
  /** Color propio de la unidad (rangos configurados); si no, rojo / ámbar / verde según el % */
  color?: string | null
}) {
  const raw = percent ?? (l !== null && capacity ? (l / capacity) * 100 : null)
  const pct = raw === null ? null : Math.min(100, Math.max(0, raw))
  const color =
    custom ?? (pct === null ? 'var(--color-brand)' : pct < 15 ? '#ef4444' : pct < 30 ? '#f59e0b' : '#22c55e')
  const lit = pct === null ? 0 : Math.round((pct / 100) * SEGMENTS)
  // Con % y capacidad del tanque se estiman los litros
  const shownLiters = l ?? (pct !== null && capacity ? (pct / 100) * capacity : null)

  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="eyebrow">{label}</span>
        <span className="data text-lg font-semibold leading-none" style={{ color }}>
          {pct !== null ? `${Math.round(pct)}%` : liters(l!)}
        </span>
      </div>
      {pct !== null ? (
        <>
          <div className="flex gap-[3px]">
            {Array.from({ length: SEGMENTS }, (_, i) => (
              <span
                key={i}
                className="h-2 flex-1 rounded-[2px] transition-colors"
                style={
                  i < lit
                    ? { backgroundColor: color, boxShadow: `0 0 6px -1px ${color}` }
                    : { backgroundColor: 'rgb(255 255 255 / 0.07)' }
                }
              />
            ))}
          </div>
          <div className="data flex justify-between text-[10px] text-faint">
            <span>E</span>
            {shownLiters !== null && (
              <span>{capacity ? `${liters(shownLiters)} / ${liters(capacity)}` : liters(shownLiters)}</span>
            )}
            <span>F</span>
          </div>
        </>
      ) : (
        <p className="text-[11px] text-faint">
          Para ver la barra, cargá la capacidad del tanque en el backend: atributo <span className="data">fuelCapacity</span>{' '}
          (litros) del vehículo.
        </p>
      )}
    </div>
  )
}

const tempColor = (c: number) =>
  c < -5 ? '#60a5fa' : c < 8 ? '#22d3ee' : c < 30 ? '#22c55e' : c < 60 ? '#f59e0b' : '#ef4444'

/** Temperatura de un sensor, por defecto en una escala de −30 a 80 °C */
export function TempGauge({
  celsius,
  label = 'Temperatura',
  min = -30,
  max = 80,
}: {
  celsius: number
  label?: string
  min?: number
  max?: number
}) {
  const ratio = (Math.min(max, Math.max(min, celsius)) - min) / (max - min)
  /** Posición del 0 °C dentro de la escala (solo si el 0 entra en ella) */
  const zeroAt = min < 0 && max > 0 ? -min / (max - min) : null
  const color = tempColor(celsius)

  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="eyebrow">{label}</span>
        <span className="data text-lg font-semibold leading-none" style={{ color }}>
          {celsius.toFixed(1)}°C
        </span>
      </div>
      <div className="relative h-2 rounded-full bg-[linear-gradient(90deg,#60a5fa_15%,#22d3ee_29%,#22c55e_45%,#f59e0b_68%,#ef4444_88%)] opacity-80">
        <span
          className="absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-bg transition-[left] duration-500"
          style={{ left: `${ratio * 100}%`, backgroundColor: color, boxShadow: `0 0 10px ${color}` }}
        />
      </div>
      <div className="data relative h-3 text-[10px] text-faint">
        <span className="absolute left-0">{min}°</span>
        {zeroAt !== null && zeroAt > 0.12 && zeroAt < 0.88 && (
          <span className="absolute -translate-x-1/2" style={{ left: `${zeroAt * 100}%` }}>
            0°
          </span>
        )}
        <span className="absolute right-0">{max}°</span>
      </div>
    </div>
  )
}
