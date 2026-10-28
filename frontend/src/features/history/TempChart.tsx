import { useMemo, type PointerEvent } from 'react'
import { temperatureLabel, temperatureProfile } from '@/features/unit/temperature'

const W = 320
const H = 72

/** Perfil de temperatura del recorrido (misma interacción que SpeedChart). Los huecos sin lectura cortan la línea. */
export function TempChart({
  temps,
  index,
  onSeek,
}: {
  temps: (number | null)[]
  index: number
  onSeek: (index: number) => void
}) {
  const profile = useMemo(() => temperatureProfile(temps, W, H), [temps])

  const seek = (e: PointerEvent<SVGSVGElement>) => {
    if (e.type === 'pointermove' && e.buttons !== 1) return
    const rect = e.currentTarget.getBoundingClientRect()
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
    onSeek(Math.round(ratio * (temps.length - 1)))
  }

  const x = temps.length > 1 ? (index / (temps.length - 1)) * W : 0

  return (
    <div className="space-y-1">
      <div className="flex justify-between">
        <span className="eyebrow">Perfil de temperatura</span>
        {profile && (
          <span className="data text-[10px] text-faint">
            {temperatureLabel(profile.min)} a {temperatureLabel(profile.max)}
          </span>
        )}
      </div>
      {profile ? (
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          role="img"
          aria-label="Perfil de temperatura del recorrido"
          className="h-20 w-full cursor-pointer touch-none rounded-lg border border-line bg-bg/50"
          onPointerDown={seek}
          onPointerMove={seek}
        >
          {[0.25, 0.5, 0.75].map((f) => (
            <line key={f} x1={0} x2={W} y1={H * f} y2={H * f} stroke="rgb(255 255 255 / 0.05)" vectorEffect="non-scaling-stroke" />
          ))}
          <path d={profile.path} fill="none" stroke="var(--color-brand)" strokeWidth={1.5} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          <line x1={x} x2={x} y1={0} y2={H} stroke="#fff" strokeOpacity={0.8} strokeWidth={1} vectorEffect="non-scaling-stroke" />
        </svg>
      ) : (
        <p className="rounded-lg border border-line p-3 text-xs text-muted">El sensor de temperatura no reportó lecturas en este recorrido.</p>
      )}
    </div>
  )
}
