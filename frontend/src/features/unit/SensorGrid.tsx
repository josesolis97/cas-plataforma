import { cn } from '@/lib/utils'
import type { SensorView } from './sensorConfig'
import { sensorIcon } from './sensorIcons'

/** Tarjetas de sensores con el nombre, el ícono y los textos configurados en la unidad */
export function SensorGrid({ views }: { views: SensorView[] }) {
  return (
    <div className="grid grid-cols-3 gap-2">
      {views.map(({ sensor, config, label, active, text }) => {
        const Icon = sensorIcon(sensor.kind, config.icon, active)
        return (
          <div
            key={sensor.key}
            className={cn(
              'min-w-0 rounded-xl border border-line bg-elevated p-2.5',
              active && 'border-green-500/40 bg-green-500/5',
            )}
          >
            <div className={cn('flex items-center gap-1.5 text-faint [&_svg]:size-3.5', active && 'text-green-400')}>
              <Icon className="shrink-0" />
              <span className="eyebrow truncate" title={label}>
                {label}
              </span>
            </div>
            <div className={cn('data mt-1 truncate text-sm font-semibold', active && 'text-green-400')} title={text}>
              {text}
            </div>
          </div>
        )
      })}
    </div>
  )
}
