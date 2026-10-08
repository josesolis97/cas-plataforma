import { useMutation } from '@tanstack/react-query'
import { ChevronDown, Eye, EyeOff, Plus, RotateCcw, Save, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { api, standardSensorDef, type Position, type Sensor, type SensorKind, type Unit } from '@/api'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Input, Label, Select } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { useLive } from '@/stores/live'
import {
  configuredSensorKeys,
  customSensor,
  defaultSensorTexts,
  EMPTY_SENSOR_CONFIG,
  isCustomSensorKey,
  positionSensors,
  readSensorConfig,
  sensorConfigPatch,
  viewSensor,
  type SensorConfig,
  type SensorType,
} from './sensorConfig'
import { SENSOR_ICON_OPTIONS, sensorIcon, type SensorIconId } from './sensorIcons'

interface Props {
  unit: Unit
  position: Position
  onClose: () => void
}

const SWITCH_KINDS = new Set<SensorKind>(['input', 'output', 'door', 'lock'])
/** Atributos que se ofrecen para agregar aunque el equipo todavía no los informe */
const SUGGESTED = [
  ...Array.from({ length: 8 }, (_, i) => `in${i + 1}`),
  ...Array.from({ length: 4 }, (_, i) => `out${i + 1}`),
  ...Array.from({ length: 4 }, (_, i) => `adc${i + 1}`),
]
/** Mismo formato que acepta la clave del atributo de configuración (sensor.<clave>.<campo>) */
const VALID_KEY = /^[A-Za-z0-9_-]+$/
const natural = (a: string, b: string) => a.localeCompare(b, 'es', { numeric: true })

/** Nombre sugerido para un atributo que la plataforma no reconoce */
const suggestedLabel = (key: string) => {
  const adc = /^adc(\d+)$/.exec(key)
  return adc ? `Entrada analógica ${adc[1]}` : key
}

/** Nombres, íconos y textos de los sensores de una unidad; también agrega y quita sensores (solo administradores) */
export function SensorEditor({ unit, position, onClose }: Props) {
  const [initialKeys] = useState(() => [
    ...new Set([
      ...positionSensors(position, unit.attributes).map((s) => s.key),
      ...configuredSensorKeys(unit.attributes).sort(natural),
    ]),
  ])
  const [keys, setKeys] = useState(initialKeys)
  /** null = quitar toda la configuración de ese sensor al guardar */
  const [drafts, setDrafts] = useState<Record<string, SensorConfig | null>>(() =>
    Object.fromEntries(initialKeys.map((k) => [k, readSensorConfig(unit.attributes, k)])),
  )
  const [expanded, setExpanded] = useState<string | null>(null)

  const save = useMutation({
    mutationFn: () =>
      api.updateUnitAttributes(
        unit.id,
        Object.assign({}, ...Object.entries(drafts).map(([key, c]) => sensorConfigPatch(key, c))),
      ),
    onSuccess: (updated) => {
      useLive.getState().apply({ units: [updated] })
      onClose()
    },
  })

  const set = (key: string, patch: Partial<SensorConfig>) =>
    setDrafts((d) => ({ ...d, [key]: { ...(d[key] ?? EMPTY_SENSOR_CONFIG), ...patch } }))

  /** Lectura actual del sensor con la configuración en edición (null = sin datos en la última posición) */
  const reading = (key: string, c: SensorConfig): Sensor | null =>
    isCustomSensorKey(key)
      ? key in position.attributes
        ? customSensor(key, position.attributes[key], c)
        : null
      : (position.sensors.find((s) => s.key === key) ?? null)

  const add = (key: string) => {
    const raw = position.attributes[key]
    const current = readSensorConfig(unit.attributes, key)
    const custom = isCustomSensorKey(key)
    setKeys((k) => [...k, key])
    setDrafts((d) => ({
      ...d,
      [key]: {
        ...current,
        label: current.label || (custom ? suggestedLabel(key) : ''),
        type: custom ? (current.type ?? (typeof raw === 'boolean' ? 'switch' : 'number')) : null,
      },
    }))
    setExpanded(key)
  }

  const remove = (key: string) => {
    const reported = !isCustomSensorKey(key) && position.sensors.some((s) => s.key === key)
    if (reported) {
      // Un sensor que la plataforma reconoce y el equipo informa sigue apareciendo: vuelve a como venía
      setDrafts((d) => ({ ...d, [key]: { ...EMPTY_SENSOR_CONFIG } }))
      return
    }
    setKeys((k) => k.filter((x) => x !== key))
    setDrafts((d) => ({ ...d, [key]: null }))
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!save.isPending) save.mutate()
  }

  return (
    <form onSubmit={submit} className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="eyebrow">Personalizar sensores</h3>
        <span className="text-[11px] text-faint">Solo en esta unidad</span>
      </div>

      {keys.length > 0 && (
        <ul className="space-y-1.5">
          {keys.map((key) => {
            const config = drafts[key] ?? EMPTY_SENSOR_CONFIG
            const custom = isCustomSensorKey(key)
            const def = standardSensorDef(key)
            const sensor = reading(key, config)
            const view = sensor ? viewSensor(sensor, config) : null
            const type: SensorType | null = custom
              ? (config.type ?? (typeof position.attributes[key] === 'boolean' ? 'switch' : 'number'))
              : null
            const isSwitch = custom
              ? type === 'switch'
              : sensor
                ? typeof sensor.value === 'boolean'
                : !!def && SWITCH_KINDS.has(def.kind)
            const kind: SensorKind = sensor?.kind ?? def?.kind ?? (isSwitch ? 'input' : 'analog')
            const Icon = sensorIcon(kind, config.icon, view?.active ?? null)
            const reported = !custom && sensor !== null
            const open = expanded === key
            return (
              <li key={key} className={cn('rounded-xl border border-line bg-elevated', config.hidden && 'opacity-60')}>
                <div className="flex items-center gap-1.5 p-2">
                  <span
                    className={cn(
                      'flex size-8 shrink-0 items-center justify-center rounded-lg border border-line text-faint [&_svg]:size-4',
                      view?.active && 'border-green-500/40 bg-green-500/10 text-green-400',
                    )}
                    title={view?.text}
                  >
                    <Icon />
                  </span>
                  <div className="min-w-0 flex-1">
                    <Input
                      className="h-8"
                      value={config.label}
                      placeholder={def?.label ?? key}
                      maxLength={40}
                      aria-label={`Nombre de ${def?.label ?? key}`}
                      onChange={(e) => set(key, { label: e.target.value })}
                    />
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    title={config.hidden ? 'Oculto: mostrar' : 'Ocultar'}
                    onClick={() => set(key, { hidden: !config.hidden })}
                  >
                    {config.hidden ? <EyeOff /> : <Eye />}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    title={reported ? 'Restablecer nombre, ícono y textos' : 'Quitar sensor'}
                    onClick={() => remove(key)}
                  >
                    {reported ? <RotateCcw /> : <Trash2 />}
                  </Button>
                  {(isSwitch || custom) && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      title={open ? 'Menos opciones' : 'Más opciones'}
                      onClick={() => setExpanded(open ? null : key)}
                    >
                      <ChevronDown className={cn('transition-transform', open && 'rotate-180')} />
                    </Button>
                  )}
                </div>
                <div className="data -mt-1 flex gap-1.5 truncate px-2 pb-2 pl-12 text-[10px] text-faint">
                  <span>{key}</span>
                  {custom && <span className="text-brand/80">personalizado</span>}
                  <span>·</span>
                  <span className="truncate">{view ? view.text : 'sin datos en la última posición'}</span>
                </div>

                {open && (
                  <div className="space-y-3 border-t border-line p-2.5">
                    {custom && (
                      <CustomOptions
                        config={config}
                        type={type!}
                        raw={position.attributes[key]}
                        onChange={(patch) => set(key, patch)}
                      />
                    )}
                    {isSwitch && <SwitchOptions kind={kind} config={config} onChange={(patch) => set(key, patch)} />}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}

      <AddSensor position={position} existing={new Set(keys)} onAdd={add} />

      {save.isError && <p className="text-xs text-red-400">No se pudo guardar: {save.error.message}</p>}

      <div className="flex gap-2">
        <Button type="button" variant="outline" size="sm" className="flex-1" onClick={onClose} disabled={save.isPending}>
          Cancelar
        </Button>
        <Button type="submit" size="sm" className="flex-1" disabled={save.isPending}>
          {save.isPending ? <Spinner className="size-4" /> : <Save />}
          Guardar
        </Button>
      </div>
    </form>
  )
}

const OTHER = '__other'

/** Elegir un atributo del equipo para mostrarlo como sensor */
function AddSensor({
  position,
  existing,
  onAdd,
}: {
  position: Position
  existing: Set<string>
  onAdd: (key: string) => void
}) {
  const [choice, setChoice] = useState('')
  const [other, setOther] = useState('')

  const reported = Object.keys(position.attributes)
    .filter((k) => !existing.has(k) && VALID_KEY.test(k))
    .sort(natural)
  const suggested = SUGGESTED.filter((k) => !existing.has(k) && !(k in position.attributes))
  const preview = (v: unknown) => {
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v)
    return s.length > 20 ? `${s.slice(0, 20)}…` : s
  }

  const key = choice === OTHER ? other.trim() : choice
  const otherError =
    choice === OTHER && key
      ? !VALID_KEY.test(key)
        ? 'Solo letras, números, "_" y "-".'
        : existing.has(key)
          ? 'Ese sensor ya está en la lista.'
          : null
      : null
  const canAdd = !!key && !otherError

  return (
    <div className="space-y-2 rounded-xl border border-dashed border-line-strong p-2.5">
      <Label htmlFor="add-sensor">Agregar sensor</Label>
      <div className="flex gap-2">
        <Select id="add-sensor" className="h-8 min-w-0 flex-1 text-xs" value={choice} onChange={(e) => setChoice(e.target.value)}>
          <option value="">Elegí un dato del equipo…</option>
          {reported.length > 0 && (
            <optgroup label="Informados en la última posición">
              {reported.map((k) => (
                <option key={k} value={k}>
                  {standardSensorDef(k)?.label ?? k} ({k} = {preview(position.attributes[k])})
                </option>
              ))}
            </optgroup>
          )}
          {suggested.length > 0 && (
            <optgroup label="Todavía sin datos">
              {suggested.map((k) => (
                <option key={k} value={k}>
                  {standardSensorDef(k)?.label ?? suggestedLabel(k)} ({k})
                </option>
              ))}
            </optgroup>
          )}
          <option value={OTHER}>Otro atributo…</option>
        </Select>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!canAdd}
          onClick={() => {
            onAdd(key)
            setChoice('')
            setOther('')
          }}
        >
          <Plus />
          Agregar
        </Button>
      </div>
      {choice === OTHER && (
        <Input
          className="h-8"
          value={other}
          placeholder="Nombre del atributo, por ejemplo io200"
          maxLength={40}
          onChange={(e) => setOther(e.target.value)}
          autoFocus
        />
      )}
      {otherError && <p className="text-[11px] text-red-400">{otherError}</p>}
      <p className="text-[11px] leading-snug text-faint">
        Lo que no informe el equipo aparece cuando llegue en una posición. El equipo tiene que estar configurado para
        enviarlo.
      </p>
    </div>
  )
}

/** Sensores personalizados: cómo interpretar el valor crudo */
function CustomOptions({
  config,
  type,
  raw,
  onChange,
}: {
  config: SensorConfig
  type: SensorType
  raw: unknown
  onChange: (patch: Partial<SensorConfig>) => void
}) {
  const numberField = (field: 'scale' | 'offset' | 'decimals', label: string, placeholder: string) => (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <Input
        className="h-8"
        type="number"
        step={field === 'decimals' ? 1 : 'any'}
        min={field === 'decimals' ? 0 : undefined}
        max={field === 'decimals' ? 6 : undefined}
        value={config[field] ?? ''}
        placeholder={placeholder}
        onChange={(e) => onChange({ [field]: e.target.value === '' ? null : Number(e.target.value) })}
      />
    </div>
  )

  return (
    <>
      <div className="space-y-1.5">
        <Label>Tipo</Label>
        <div className="grid grid-cols-2 gap-1 rounded-xl border border-line bg-elevated p-1">
          {(
            [
              ['number', 'Valor numérico'],
              ['switch', 'Encendido / apagado'],
            ] as const
          ).map(([t, label]) => (
            <button
              key={t}
              type="button"
              onClick={() => onChange({ type: t })}
              className={cn(
                'h-7 rounded-lg text-xs font-medium transition-all',
                t === type ? 'bg-brand/15 text-brand' : 'text-muted hover:text-fg',
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {type === 'number' && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1.5">
              <Label>Unidad</Label>
              <Input
                className="h-8"
                value={config.unit}
                placeholder="V, %, l, bar…"
                maxLength={8}
                onChange={(e) => onChange({ unit: e.target.value })}
              />
            </div>
            {numberField('decimals', 'Decimales', '2')}
            {numberField('scale', 'Multiplicar por', '1')}
            {numberField('offset', 'Sumar', '0')}
          </div>
          <p className="text-[11px] leading-snug text-faint">
            Valor mostrado = crudo × multiplicar + sumar.
            {raw !== undefined && (
              <>
                {' '}
                Crudo actual: <span className="data text-muted">{String(raw)}</span>
              </>
            )}
          </p>
        </>
      )}
      {type === 'switch' && (
        <p className="text-[11px] leading-snug text-faint">Activo cuando el valor es distinto de 0.</p>
      )}
    </>
  )
}

function SwitchOptions({
  kind,
  config,
  onChange,
}: {
  kind: SensorKind
  config: SensorConfig
  onChange: (patch: Partial<SensorConfig>) => void
}) {
  const defaults = defaultSensorTexts({ kind })
  const AutoIcon = sensorIcon(kind, null, true)
  const choices: { id: SensorIconId | null; label: string; Icon: typeof AutoIcon }[] = [
    { id: null, label: 'Automático', Icon: AutoIcon },
    ...SENSOR_ICON_OPTIONS.map((o) => ({ id: o.id, label: o.label, Icon: o.on })),
  ]

  return (
    <>
      <div className="space-y-1.5">
        <Label>Ícono</Label>
        <div className="grid grid-cols-8 gap-1">
          {choices.map(({ id, label, Icon }) => (
            <button
              key={id ?? 'auto'}
              type="button"
              title={label}
              aria-label={label}
              aria-pressed={config.icon === id}
              onClick={() => onChange({ icon: id })}
              className={cn(
                'flex h-8 items-center justify-center rounded-lg text-muted transition-all hover:bg-hover hover:text-fg [&_svg]:size-4',
                config.icon === id && 'bg-brand/15 text-brand ring-1 ring-brand/40 hover:bg-brand/15 hover:text-brand',
              )}
            >
              <Icon />
            </button>
          ))}
        </div>
      </div>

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
    </>
  )
}
