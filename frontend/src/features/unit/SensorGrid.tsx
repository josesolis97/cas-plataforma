import { cn } from '@/lib/utils'
import { colorClasses } from './sensorColors'
import type { SensorView } from './sensorConfig'
import { sensorIcon } from './sensorIcons'

/** Tarjetas de sensores con el nombre, el ícono, los textos y los colores configurados en la unidad */
export function SensorGrid({ views }: { views: SensorView[] }) {
  return (
    <div className="grid grid-cols-3 gap-2">
      {views.map(({ sensor, config, label, active, text, color }) => {
        const Icon = sensorIcon(sensor.kind, config.icon, active)
        const c = colorClasses(color)
        return (
          <div key={sensor.key} className={cn('min-w-0 rounded-xl border border-line bg-elevated p-2.5', c.card)}>
            <div className={cn('flex items-center gap-1.5 text-faint [&_svg]:size-3.5', c.text)}>
              <Icon className="shrink-0" />
              <span className="eyebrow truncate" title={label}>
                {label}
              </span>
            </div>
            <div className={cn('data mt-1 truncate text-sm font-semibold', c.text)} title={text}>
              {text}
            </div>
          </div>
        )
      })}
    </div>
  )
}
