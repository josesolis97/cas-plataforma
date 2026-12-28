import { useMutation } from '@tanstack/react-query'
import {
  Activity,
  ChevronDown,
  Eye,
  EyeOff,
  Fuel,
  Gauge,
  Hourglass,
  KeyRound,
  Milestone,
  Navigation,
  Plus,
  RotateCcw,
  Save,
  Thermometer,
  Trash2,
  type LucideIcon,
} from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { api, type Position, type Unit } from '@/api'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/Combobox'
import type { ComboOption, OptionGroup } from '@/components/comboboxLogic'
import { Input, Label } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { useLive } from '@/stores/live'
import {
  defaultScale,
  EMPTY_GAUGE_CONFIG,
  extraReading,
  extraSlots,
  fuelMode,
  fuelReading,
  gaugeConfigPatch,
  gaugeUnit,
  GPS_SPEED,
  hoursReading,
  indicatorType,
  isExtraSlot,
  isHideable,
  isTraccarKey,
  nextExtraSlot,
  odometerReading,
  readGaugeConfig,
  slotDef,
  sourceValue,
  speedReading,
  statusReading,
  tempReading,
  type FixedSlot,
  type GaugeConfig,
  type GaugeSlot,
  type IndicatorType,
} from './gaugeConfig'
import { colorClasses } from './sensorColors'
import { sectionedOptions } from './sourceOptions'
import { SENSOR_ICON_OPTIONS } from './sensorIcons'
import { IconPicker, RangeColorOptions, SwitchOptions } from './SensorOptions'

interface Props {
  unit: Unit
  position: Position
  /** Instrumentos fijos del bloque */
  slots: FixedSlot[]
  /** Permite agregar y quitar indicadores (bloque del velocímetro) */
  extras?: boolean
  title: string
  onClose: () => void
}

/** Ícono de cada instrumento cuando no tiene uno elegido */
const SLOT_ICONS: Record<FixedSlot, LucideIcon> = {
  speed: Gauge,
  course: Navigation,
  status: KeyRound,
  fuel: Fuel,
  temp: Thermometer,
  temp2: Thermometer,
  odometer: Milestone,
  hours: Hourglass,
}
const slotIcon = (slot: GaugeSlot) => (isExtraSlot(slot) ? Activity : SLOT_ICONS[slot])

const VALID_KEY = /^[A-Za-z0-9_-]+$/
const natural = (a: string, b: string) => a.localeCompare(b, 'es', { numeric: true })
const fmt = (n: number, decimals = 1) => n.toLocaleString('es-AR', { maximumFractionDigits: decimals })

/** La unidad sin ocultar el instrumento, para mostrar su valor en el editor aunque esté oculto */
const unhidden = (unit: Unit, slot: GaugeSlot): Unit => ({
  ...unit,
  attributes: { ...unit.attributes, [`gauge.${slot}.hidden`]: null },
})

/** Valor que mostraría el instrumento con la configuración en edición */
function preview(slot: GaugeSlot, unit: Unit, position: Position): { text: string; active: boolean | null } {
  const none = { text: 'sin datos en la última posición', active: null }
  const u = unhidden(unit, slot)
  if (isExtraSlot(slot)) {
    if (!readGaugeConfig(u.attributes, slot).source) return { text: 'elegí un dato', active: null }
    const r = extraReading(u, position, slot)
    return r.text === '—' ? none : { text: r.text, active: r.active }
  }
  switch (slot) {
    case 'speed':
      return { text: `${Math.round(speedReading(u, position)!.kmh)} km/h`, active: null }
    case 'course':
      return { text: `${Math.round(position.course)}°`, active: null }
    case 'status': {
      const r = statusReading(u, position)!
      return r.active === null ? none : { text: r.text, active: r.active }
    }
    case 'fuel': {
      const r = fuelReading(u, position)
      if (!r) return none
      return { text: r.percent !== null ? `${fmt(r.percent, 0)} %` : `${fmt(r.liters!)} l`, active: null }
    }
    case 'temp':
    case 'temp2': {
      if (slot === 'temp2' && !readGaugeConfig(u.attributes, slot).source) return { text: 'elegí un dato', active: null }
      const r = tempReading(u, position, slot)
      return r ? { text: `${fmt(r.celsius)} °C`, active: null } : none
    }
    case 'odometer': {
      const r = odometerReading(u, position)
      return r.km === null ? none : { text: `${fmt(r.km, 2)} km`, active: null }
    }
    case 'hours': {
      const r = hoursReading(u, position)
      return r?.ms == null ? none : { text: `${fmt(r.ms / 3_600_000)} h`, active: null }
    }
  }
}

/** Fuente, nombre, ícono, colores y escala de los instrumentos de un bloque (solo administradores) */
export function GaugeEditor({ unit, position, slots, extras = false, title, onClose }: Props) {
  // Los indicadores agregados van después del de motor
  const [order, setOrder] = useState<GaugeSlot[]>(() => {
    if (!extras) return slots
    const at = slots.indexOf('status') + 1
    return [...slots.slice(0, at), ...extraSlots(unit.attributes), ...slots.slice(at)]
  })
  /** null = indicador agregado que se quita al guardar */
  const [drafts, setDrafts] = useState<Record<string, GaugeConfig | null>>(() =>
    Object.fromEntries(order.map((s) => [s, readGaugeConfig(unit.attributes, s)])),
  )
  const [expanded, setExpanded] = useState<GaugeSlot | null>(null)

  const patch = () => Object.assign({}, ...order.map((s) => gaugeConfigPatch(s, drafts[s] ?? null)))
  const save = useMutation({
    mutationFn: () => api.updateUnitAttributes(unit.id, patch()),
    onSuccess: (updated) => {
      useLive.getState().apply({ units: [updated] })
      onClose()
    },
  })

  const set = (slot: GaugeSlot, p: Partial<GaugeConfig>) =>
    setDrafts((d) => ({ ...d, [slot]: { ...(d[slot] ?? EMPTY_GAUGE_CONFIG), ...p } }))

  const add = (source: string) => {
    const slot = nextExtraSlot(order)
    const raw = sourceValue(position, source)
    setOrder((o) => {
      const last = Math.max(o.indexOf('status'), ...o.map((s, i) => (isExtraSlot(s) ? i : -1)))
      return [...o.slice(0, last + 1), slot, ...o.slice(last + 1)]
    })
    setDrafts((d) => ({ ...d, [slot]: { ...EMPTY_GAUGE_CONFIG, source, type: typeof raw === 'boolean' ? 'switch' : 'number' } }))
    setExpanded(slot)
  }

  // La unidad con la configuración en edición, para mostrar cómo quedaría cada instrumento
  const draftUnit: Unit = { ...unit, attributes: { ...unit.attributes, ...patch() } }
  const visible = order.filter((s) => drafts[s] !== null)

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!save.isPending) save.mutate()
  }

  return (
    <form onSubmit={submit} className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="eyebrow">Personalizar {title}</h3>
        <span className="text-[11px] text-faint">Solo en esta unidad</span>
      </div>

      <ul className="space-y-1.5">
        {visible.map((slot) => {
          const config = drafts[slot] ?? EMPTY_GAUGE_CONFIG
          const def = slotDef(slot, config)
          const extra = isExtraSlot(slot)
          const shown = preview(slot, draftUnit, position)
          const option = SENSOR_ICON_OPTIONS.find((o) => o.id === config.icon)
          const Icon = option ? (shown.active === false ? option.off : option.on) : slotIcon(slot)
          const badge =
            slot === 'status'
              ? statusReading(unhidden(draftUnit, slot), position)?.color
              : extra && config.source
                ? extraReading(draftUnit, position, slot).color
                : null
          const open = expanded === slot
          return (
            <li key={slot} className={cn('rounded-xl border border-line bg-elevated', config.hidden && 'opacity-60')}>
              <div className="flex items-center gap-1.5 p-2">
                <span
                  className={cn(
                    'flex size-8 shrink-0 items-center justify-center rounded-lg border border-line text-faint [&_svg]:size-4',
                    colorClasses(badge ?? null).badge,
                  )}
                  title={def.title}
                >
                  <Icon />
                </span>
                <div className="min-w-0 flex-1">
                  <Input
                    className="h-8"
                    value={config.label}
                    placeholder={def.label}
                    maxLength={40}
                    aria-label={`Nombre de ${def.title}`}
                    onChange={(e) => set(slot, { label: e.target.value })}
                  />
                </div>
                {isHideable(slot) && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    title={config.hidden ? 'Oculto: mostrar' : 'Ocultar'}
                    onClick={() => set(slot, { hidden: !config.hidden })}
                  >
                    {config.hidden ? <EyeOff /> : <Eye />}
                  </Button>
                )}
                {extra ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    title="Quitar indicador"
                    onClick={() => setDrafts((d) => ({ ...d, [slot]: null }))}
                  >
                    <Trash2 />
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    title="Volver a lo automático"
                    onClick={() => setDrafts((d) => ({ ...d, [slot]: { ...EMPTY_GAUGE_CONFIG } }))}
                  >
                    <RotateCcw />
                  </Button>
                )}
                {slot !== 'course' && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    title={open ? 'Menos opciones' : 'Más opciones'}
                    onClick={() => setExpanded(open ? null : slot)}
                  >
                    <ChevronDown className={cn('transition-transform', open && 'rotate-180')} />
                  </Button>
                )}
              </div>
              <div className="data -mt-1 flex gap-1.5 truncate px-2 pb-2 pl-12 text-[10px] text-faint">
                <span>{def.title}</span>
                <span>·</span>
                <span>{config.source || (def.auto !== null ? 'automático' : slot === 'course' ? 'GPS' : 'sin dato')}</span>
                <span>·</span>
                <span className="truncate">{shown.text}</span>
              </div>

              {open && (
                <div className="space-y-3 border-t border-line p-2.5">
                  <SourcePicker
                    slot={slot}
                    config={config}
                    position={position}
                    onChange={(source) => set(slot, { source, scale: null, offset: null, mode: null })}
                  />
                  {extra ? (
                    <ExtraOptions config={config} position={position} onChange={(p) => set(slot, p)} />
                  ) : (
                    <>
                      {config.source && def.kind === 'number' && (
                        <Conversion slot={slot} config={config} position={position} onChange={(p) => set(slot, p)} />
                      )}
                      <SlotOptions slot={slot} config={config} onChange={(p) => set(slot, p)} />
                    </>
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ul>

      {extras && <AddIndicator position={position} onAdd={add} />}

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

/**
 * Datos de la última posición que sirven para un instrumento, agrupados: sugeridos, predeterminados
 * de Traccar y telemetría cruda (o atributos calculados). kind null = cualquiera.
 */
function sourceGroups(position: Position, kind: IndicatorType | null, suggestedKeys: string[]) {
  const attrs = position.attributes
  const usable = (k: string) => {
    const v = sourceValue(position, k)
    if (typeof v === 'boolean') return true
    if (typeof v === 'number') return Number.isFinite(v)
    // Texto: solo si es un número, o en indicadores agregados (estados calculados como "Enganchado")
    if (typeof v !== 'string' || !v.trim()) return false
    return kind === null || (kind === 'number' && Number.isFinite(Number(v)))
  }
  const present = Object.keys(attrs).filter((k) => VALID_KEY.test(k) && usable(k))
  const suggested = suggestedKeys.filter((k) => k === GPS_SPEED || (k in attrs && usable(k)))
  return {
    suggested,
    traccar: present.filter((k) => isTraccarKey(k) && !suggested.includes(k)).sort(natural),
    raw: present.filter((k) => !isTraccarKey(k) && !suggested.includes(k)).sort(natural),
  }
}

const OTHER = '__other'

function sourceChoices(position: Position, groups: ReturnType<typeof sourceGroups>, lead: ComboOption | null): OptionGroup[] {
  const show = (v: unknown) => {
    const s = String(v)
    return s.length > 16 ? `${s.slice(0, 16)}…` : s
  }
  const option = (k: string) => ({
    value: k,
    label: k === GPS_SPEED ? `Velocidad GPS (${Math.round(position.speedKmh)} km/h)` : `${k} = ${show(position.attributes[k])}`,
  })
  return sectionedOptions(
    lead,
    [
      { label: 'Sugeridos', options: groups.suggested.map(option) },
      { label: 'CAS GPS (predeterminados)', options: groups.traccar.map(option) },
      { label: 'Telemetría cruda y atributos calculados', options: groups.raw.map(option) },
    ],
    { value: OTHER, label: 'Otro atributo…' },
  )
}

/** De qué dato sale el instrumento: automático, datos de Traccar o telemetría cruda del equipo */
function SourcePicker({
  slot,
  config,
  position,
  onChange,
}: {
  slot: GaugeSlot
  config: GaugeConfig
  position: Position
  onChange: (source: string) => void
}) {
  const def = slotDef(slot, config)
  const value = config.source
  const groups = sourceGroups(position, def.kind, def.suggested)
  // Vacío = automático o, sin automático (Temperatura 2), todavía sin elegir: en los dos casos va la lista
  const listed =
    value === '' ||
    groups.suggested.includes(value) ||
    groups.traccar.includes(value) ||
    groups.raw.includes(value)
  const [other, setOther] = useState(!listed)
  // El rumbo no cambia de fuente
  if (slot === 'course') return null

  return (
    <div className="space-y-1.5">
      <Label htmlFor={`source-${slot}`}>Dato</Label>
      <Combobox
        id={`source-${slot}`}
        className="h-8 text-xs"
        value={other ? OTHER : value}
        onChange={(v) => {
          if (v === OTHER) {
            setOther(true)
            return
          }
          setOther(false)
          onChange(v)
        }}
        groups={sourceChoices(position, groups, def.auto !== null ? { value: '', label: `Automático (${def.auto})` } : null)}
        placeholder="Elegí un dato…"
      />
      {other && (
        <Input
          className="h-8"
          value={value}
          placeholder="Nombre del atributo, por ejemplo io87"
          maxLength={40}
          onChange={(e) => onChange(e.target.value.trim())}
          autoFocus
        />
      )}
      {other && value && !VALID_KEY.test(value) && <p className="text-[11px] text-red-400">Solo letras, números, "_" y "-".</p>}
      <p className="text-[11px] leading-snug text-faint">
        Se listan los datos de la última posición. Uno que el equipo todavía no mandó se carga con «Otro atributo».
      </p>
    </div>
  )
}

/** Agregar un indicador al lado del velocímetro a partir de un dato del equipo */
function AddIndicator({ position, onAdd }: { position: Position; onAdd: (source: string) => void }) {
  const [choice, setChoice] = useState('')
  const [other, setOther] = useState('')
  const groups = sourceGroups(position, null, [])
  const key = choice === OTHER ? other.trim() : choice
  const canAdd = !!key && VALID_KEY.test(key)

  return (
    <div className="space-y-2 rounded-xl border border-dashed border-line-strong p-2.5">
      <Label htmlFor="add-indicator">Agregar indicador</Label>
      <div className="flex gap-2">
        <div className="min-w-0 flex-1">
          <Combobox
            id="add-indicator"
            className="h-8 text-xs"
            value={choice}
            onChange={setChoice}
            groups={sourceChoices(position, groups, { value: '', label: 'Elegí un dato del equipo…' })}
            placeholder="Elegí un dato del equipo…"
          />
        </div>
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
          placeholder="Nombre del atributo, por ejemplo io85"
          maxLength={40}
          onChange={(e) => setOther(e.target.value)}
          autoFocus
        />
      )}
      <p className="text-[11px] leading-snug text-faint">
        Por ejemplo RPM, tensión, temperatura de motor, enganche o puertas. Aparece al lado del velocímetro.
      </p>
    </div>
  )
}

/** Valor mostrado = crudo × multiplicar + sumar */
function Conversion({
  slot,
  config,
  position,
  onChange,
}: {
  slot: GaugeSlot
  config: GaugeConfig
  position: Position
  onChange: (patch: Partial<GaugeConfig>) => void
}) {
  const raw = sourceValue(position, config.source)
  const scale = config.source === GPS_SPEED ? 1 : defaultScale(config.source)
  const unit = gaugeUnit(slot, config, config.source)
  const field = (f: 'scale' | 'offset', label: string, placeholder: string) => (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <Input
        className="h-8"
        type="number"
        step="any"
        value={config[f] ?? ''}
        placeholder={placeholder}
        onChange={(e) => onChange({ [f]: e.target.value === '' ? null : Number(e.target.value) })}
      />
    </div>
  )
  return (
    <div className="space-y-1.5">
      <div className="grid grid-cols-2 gap-2">
        {field('scale', 'Multiplicar por', String(scale))}
        {field('offset', 'Sumar', '0')}
      </div>
      <p className="text-[11px] leading-snug text-faint">
        Valor{unit ? ` en ${unit}` : ''} = crudo × multiplicar + sumar.
        {raw !== undefined && (
          <>
            {' '}
            Crudo actual: <span className="data text-muted">{String(raw)}</span>
          </>
        )}
        {slot === 'odometer' && ' Si el equipo manda metros, multiplicar por 0,001.'}
        {slot === 'hours' && ' Si el equipo manda segundos, multiplicar por 0,000278 (1/3600).'}
      </p>
    </div>
  )
}

/** Indicador agregado: numérico (unidad, decimales, conversión, colores) o encendido/apagado */
function ExtraOptions({
  config,
  position,
  onChange,
}: {
  config: GaugeConfig
  position: Position
  onChange: (patch: Partial<GaugeConfig>) => void
}) {
  const type = indicatorType(config, sourceValue(position, config.source))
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
      <IconPicker value={config.icon} auto={Activity} onChange={(icon) => onChange({ icon })} />
      {type === 'number' ? (
        <>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1.5">
              <Label>Unidad</Label>
              <Input
                className="h-8"
                value={config.unit}
                placeholder="V, rpm, °C, bar…"
                maxLength={8}
                onChange={(e) => onChange({ unit: e.target.value })}
              />
            </div>
            <div className="space-y-1.5">
              <Label>Decimales</Label>
              <Input
                className="h-8"
                type="number"
                step={1}
                min={0}
                max={6}
                value={config.decimals ?? ''}
                placeholder="1"
                onChange={(e) => onChange({ decimals: e.target.value === '' ? null : Number(e.target.value) })}
              />
            </div>
          </div>
          <Conversion slot="ind0" config={config} position={position} onChange={onChange} />
          <RangeColorOptions config={config} unit={config.unit} onChange={onChange} />
        </>
      ) : (
        <SwitchOptions kind="input" defaults={{ on: 'Encendido', off: 'Apagado' }} config={config} onChange={onChange} />
      )}
    </>
  )
}

/** Opciones propias de cada instrumento fijo */
function SlotOptions({
  slot,
  config,
  onChange,
}: {
  slot: GaugeSlot
  config: GaugeConfig
  onChange: (patch: Partial<GaugeConfig>) => void
}) {
  const numberField = (f: 'min' | 'max' | 'capacity', label: string, placeholder: string) => (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <Input
        className="h-8"
        type="number"
        step="any"
        value={config[f] ?? ''}
        placeholder={placeholder}
        onChange={(e) => onChange({ [f]: e.target.value === '' ? null : Number(e.target.value) })}
      />
    </div>
  )

  switch (slot) {
    case 'speed':
      return (
        <>
          <div className="grid grid-cols-2 gap-2">{numberField('max', 'Escala hasta (km/h)', '140')}</div>
          <RangeColorOptions
            config={config}
            unit="km/h"
            example="Por ejemplo, camión: mínimo 80 y máximo 90; debajo de 80 en verde, entre 80 y 90 en amarillo y encima de 90 en rojo."
            onChange={onChange}
          />
        </>
      )
    case 'status':
      return (
        <>
          <IconPicker value={config.icon} auto={KeyRound} onChange={(icon) => onChange({ icon })} />
          <SwitchOptions kind="input" defaults={{ on: 'Encendido', off: 'Apagado' }} config={config} onChange={onChange} />
        </>
      )
    case 'fuel':
      return (
        <>
          {config.source && (
            <div className="space-y-1.5">
              <Label>El dato es</Label>
              <div className="grid grid-cols-2 gap-1 rounded-xl border border-line bg-elevated p-1">
                {(
                  [
                    ['percent', 'Porcentaje'],
                    ['liters', 'Litros'],
                  ] as const
                ).map(([m, label]) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => onChange({ mode: m })}
                    className={cn(
                      'h-7 rounded-lg text-xs font-medium transition-all',
                      fuelMode(config, config.source) === m ? 'bg-brand/15 text-brand' : 'text-muted hover:text-fg',
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">{numberField('capacity', 'Tanque (litros)', 'fuelCapacity')}</div>
          <RangeColorOptions
            config={config}
            unit={fuelMode(config, config.source) === 'percent' ? '%' : 'l'}
            example="Por ejemplo, %: debajo de 15 en rojo, entre 15 y 30 en amarillo y encima de 30 en verde."
            onChange={onChange}
          />
        </>
      )
    case 'temp':
    case 'temp2':
      return (
        <div className="space-y-1.5">
          <div className="grid grid-cols-2 gap-2">
            {numberField('min', 'Escala desde (°C)', '-30')}
            {numberField('max', 'Escala hasta (°C)', '80')}
          </div>
          <p className="text-[11px] leading-snug text-faint">Para un equipo de frío, por ejemplo de −30 a 15 °C.</p>
        </div>
      )
    case 'odometer':
      return <IconPicker value={config.icon} auto={Milestone} onChange={(icon) => onChange({ icon })} />
    default:
      return null
  }
}
