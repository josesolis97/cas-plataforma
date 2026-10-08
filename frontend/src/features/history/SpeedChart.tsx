import { useMemo, type PointerEvent } from 'react'
import type { Position } from '@/api'

const W = 320
const H = 72

/** Perfil de velocidad del recorrido. Hacer clic o arrastrar mueve la reproducción. */
export function SpeedChart({
  positions,
  index,
  onSeek,
}: {
  positions: Position[]
  index: number
  onSeek: (index: number) => void
}) {
  const { path, area, max } = useMemo(() => {
    const max = Math.max(20, ...positions.map((p) => p.speedKmh))
    const n = Math.max(1, positions.length - 1)
    const pts = positions.map((p, i) => `${((i / n) * W).toFixed(1)},${(H - (p.speedKmh / max) * (H - 4)).toFixed(1)}`)
    const path = `M${pts.join('L')}`
    return { path, area: `${path}L${W},${H}L0,${H}Z`, max }
  }, [positions])

  const seek = (e: PointerEvent<SVGSVGElement>) => {
    if (e.type === 'pointermove' && e.buttons !== 1) return
    const rect = e.currentTarget.getBoundingClientRect()
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
    onSeek(Math.round(ratio * (positions.length - 1)))
  }

  const x = positions.length > 1 ? (index / (positions.length - 1)) * W : 0

  return (
    <div className="space-y-1">
      <div className="flex justify-between">
        <span className="eyebrow">Perfil de velocidad</span>
        <span className="data text-[10px] text-faint">máx {Math.round(max)} km/h</span>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="h-20 w-full cursor-pointer touch-none rounded-lg border border-line bg-bg/50"
        onPointerDown={seek}
        onPointerMove={seek}
      >
        <defs>
          <linearGradient id="speed-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--color-brand)" stopOpacity="0.45" />
            <stop offset="1" stopColor="var(--color-brand)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} x1={0} x2={W} y1={H * f} y2={H * f} stroke="rgb(255 255 255 / 0.05)" vectorEffect="non-scaling-stroke" />
        ))}
        <path d={area} fill="url(#speed-fill)" />
        <path d={path} fill="none" stroke="var(--color-brand)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
        <line x1={x} x2={x} y1={0} y2={H} stroke="#fff" strokeOpacity={0.8} strokeWidth={1} vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  )
}
