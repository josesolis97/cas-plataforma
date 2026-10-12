import type { LucideIcon } from 'lucide-react'
import type { SensorKind } from '@/api'
import { Input, Label } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { SENSOR_COLOR_CLASSES, SENSOR_COLORS, type SensorColor } from './sensorColors'
import { defaultSensorTexts, type SensorConfig } from './sensorConfig'
import { SENSOR_ICON_GROUPS, SENSOR_ICON_OPTIONS, type SensorIconId } from './sensorIcons'

// Controles compartidos por el editor de sensores y el de instrumentos (velocímetro, kilometraje):
// la configuración de ambos usa los mismos nombres de campo.

type SwitchFields = Pick<SensorConfig, 'on' | 'off' | 'invert' | 'onColor' | 'offColor'>
type RangeFields = Pick<SensorConfig, 'low' | 'high' | 'lowColor' | 'midColor' | 'highColor'>

/** Catálogo de íconos agrupado; "Automático" usa el del tipo de sensor o instrumento */
export function IconPicker({
  value,
  auto,
  onChange,
}: {
  value: SensorIconId | null
  auto: LucideIcon
  onChange: (icon: SensorIconId | null) => void
}) {
  const button = (id: SensorIconId | null, label: string, Icon: LucideIcon) => (
    <button
      key={id ?? 'auto'}
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={value === id}
      onClick={() => onChange(id)}
      className={cn(
        'flex h-8 items-center justify-center rounded-lg text-muted transition-all hover:bg-hover hover:text-fg [&_svg]:size-4',
        value === id && 'bg-brand/15 text-brand ring-1 ring-brand/40 hover:bg-brand/15 hover:text-brand',
      )}
    >
      <Icon />
    </button>
  )

  return (
    <div className="space-y-1.5">
      <Label>Ícono</Label>
      <div className="grid grid-cols-8 gap-1">{button(null, 'Automático', auto)}</div>
      {SENSOR_ICON_GROUPS.map((group) => (
        <div key={group} className="space-y-1">
          <div className="text-[10px] text-faint">{group}</div>
          <div className="grid grid-cols-8 gap-1">
            {SENSOR_ICON_OPTIONS.filter((o) => o.group === group).map((o) => button(o.id, o.label, o.on))}
          </div>
        </div>
      ))}
    </div>
  )
}

/** Encendido / apagado: textos, lógica invertida y color de cada estado */
export function SwitchOptions({
  kind,
  defaults = defaultSensorTexts({ kind }),
  config,
  onChange,
}: {
  kind: SensorKind
  /** Textos por defecto si no hay uno cargado; si no se pasan, los del tipo de sensor */
  defaults?: { on: string; off: string }
  config: SwitchFields
  onChange: (patch: Partial<SwitchFields>) => void
}) {
  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1.5">
          <Label>Texto activo</Label>
          <Input
            className="h-8"
            value={config.on}
            placeholder={defaults.on}
            maxLength={24}
            onChange={(e) => onChange({ on: e.target.value })}
          />
        </div>
        <div className="space-y-1.5">
          <Label>Texto inactivo</Label>
          <Input
            className="h-8"
            value={config.off}
            placeholder={defaults.off}
            maxLength={24}
            onChange={(e) => onChange({ off: e.target.value })}
          />
        </div>
      </div>

      <label className="flex cursor-pointer items-start gap-2 text-xs text-muted">
        <input
          type="checkbox"
          className="mt-0.5 accent-[var(--color-brand)]"
          checked={config.invert}
          onChange={(e) => onChange({ invert: e.target.checked })}
        />
        <span>
          Invertir lógica
          <span className="block text-[11px] text-faint">Para contactos normalmente cerrados: el equipo marca 1 en reposo.</span>
        </span>
      </label>

      <div className="grid grid-cols-2 gap-2">
        <ColorPicker
          label="Color activo"
          value={config.onColor ?? 'green'}
          onChange={(c) => onChange({ onColor: c === 'green' ? null : c })}
        />
        <ColorPicker
          label="Color inactivo"
          value={config.offColor ?? 'none'}
          onChange={(c) => onChange({ offColor: c === 'none' ? null : c })}
        />
      </div>
    </>
  )
}

/** Valores numéricos: color por debajo, entre y por encima de dos límites */
export function RangeColorOptions({
  config,
  unit,
  example = 'Por ejemplo, tensión: debajo de 11,5 en rojo, entre 11,5 y 14,8 en verde y encima de 14,8 en amarillo.',
  onChange,
}: {
  config: RangeFields
  unit: string
  example?: string
  onChange: (patch: Partial<RangeFields>) => void
}) {
  const limit = (field: 'low' | 'high', label: string) => (
    <div className="space-y-1.5">
      <Label>
        {label}
        {unit && <span className="normal-case text-faint"> ({unit})</span>}
      </Label>
      <Input
        className="h-8"
        type="number"
        step="any"
        value={config[field] ?? ''}
        placeholder="Sin límite"
        onChange={(e) => onChange({ [field]: e.target.value === '' ? null : Number(e.target.value) })}
      />
    </div>
  )
  const pick = (c: SensorColor) => (c === 'none' ? null : c)
  const invalid = config.low !== null && config.high !== null && config.low > config.high

  return (
    <div className="space-y-2">
      <Label>Colores por valor</Label>
      <div className="grid grid-cols-2 gap-2">
        {limit('low', 'Mínimo')}
        {limit('high', 'Máximo')}
      </div>
      {config.low !== null && (
        <ColorPicker
          label={`Por debajo de ${config.low}`}
          value={config.lowColor ?? 'none'}
          onChange={(c) => onChange({ lowColor: pick(c) })}
        />
      )}
      <ColorPicker
        label={
          config.low !== null && config.high !== null
            ? `Entre ${config.low} y ${config.high}`
            : config.low !== null
              ? `Desde ${config.low}`
              : config.high !== null
                ? `Hasta ${config.high}`
                : 'Siempre'
        }
        value={config.midColor ?? 'none'}
        onChange={(c) => onChange({ midColor: pick(c) })}
      />
      {config.high !== null && (
        <ColorPicker
          label={`Por encima de ${config.high}`}
          value={config.highColor ?? 'none'}
          onChange={(c) => onChange({ highColor: pick(c) })}
        />
      )}
      {invalid ? (
        <p className="text-[11px] text-red-400">El mínimo es mayor que el máximo.</p>
      ) : (
        <p className="text-[11px] leading-snug text-faint">{example}</p>
      )}
    </div>
  )
}

export function ColorPicker({
  label,
  value,
  onChange,
}: {
  label: string
  value: SensorColor
  onChange: (c: SensorColor) => void
}) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <div className="flex flex-wrap gap-1">
        {SENSOR_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            title={SENSOR_COLOR_CLASSES[c].label}
            aria-label={SENSOR_COLOR_CLASSES[c].label}
            aria-pressed={value === c}
            onClick={() => onChange(c)}
            className={cn(
              'flex size-7 items-center justify-center rounded-lg transition-all hover:bg-hover',
              value === c && 'bg-hover ring-1 ring-brand/60',
            )}
          >
            <span className={cn('size-3.5 rounded-full', SENSOR_COLOR_CLASSES[c].swatch)} />
          </button>
        ))}
      </div>
    </div>
  )
}
