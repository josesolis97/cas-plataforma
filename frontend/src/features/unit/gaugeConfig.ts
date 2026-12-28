import type { Position, Unit } from '@/api'
import { SENSOR_COLOR_CLASSES, type SensorColor } from './sensorColors'
import { color, flag, number, rangeColor, standardLabel, text } from './sensorConfig'
import { isSensorIconId, type SensorIconId } from './sensorIcons'

// Instrumentos del panel de la unidad (velocímetro, rumbo, indicadores, combustible, temperatura,
// odómetro y horas de motor) configurables por equipo. Igual que los sensores, se guarda en los
// atributos del equipo en Traccar, una clave por campo:
//   gauge.speed.source = io81        (vacío = automático: velocidad GPS)
//   gauge.speed.max = 120            gauge.speed.low = 80   gauge.speed.high = 90
//   gauge.status.source = enganchado gauge.status.label = Enganche   gauge.status.icon = hitch
//   gauge.course.hidden = true
//   gauge.odometer.source = io87     gauge.odometer.scale = 0.001
// Además del indicador de motor (status) se pueden agregar indicadores al lado del velocímetro:
//   gauge.ind1.source = rpm          gauge.ind1.type = number   gauge.ind1.unit = rpm
//   gauge.ind2.source = in2          gauge.ind2.type = switch   gauge.ind2.on = Abierta
// La fuente puede ser un dato predeterminado de Traccar (odometer, hours, fuelLevel…) o
// cualquier dato crudo de la telemetría (io87, adc1…). Valor mostrado = crudo × scale + offset.

export type FixedSlot = 'speed' | 'course' | 'status' | 'fuel' | 'temp' | 'temp2' | 'odometer' | 'hours'
/** Indicadores agregados por un administrador: ind1, ind2… */
export type ExtraSlot = `ind${number}`
export type GaugeSlot = FixedSlot | ExtraSlot

export const isExtraSlot = (slot: string): slot is ExtraSlot => /^ind\d+$/.test(slot)

export type FuelMode = 'percent' | 'liters'
export type IndicatorType = 'number' | 'switch'

export interface GaugeConfig {
  /** Dato del que sale el valor; vacío = automático (lo que la plataforma usaba por defecto) */
  source: string
  label: string
  icon: SensorIconId | null
  hidden: boolean
  /** Indicadores agregados: valor numérico o encendido/apagado. null = según el dato */
  type: IndicatorType | null
  /** Indicadores agregados numéricos */
  unit: string
  decimals: number | null
  /** Conversión del valor crudo; null = la de la fuente (por ejemplo metros → km) */
  scale: number | null
  offset: number | null
  /** Escala del instrumento (velocímetro: solo max; temperatura: min y max) */
  min: number | null
  max: number | null
  /** Combustible: el valor es porcentaje o litros. null = según la fuente */
  mode: FuelMode | null
  /** Combustible: capacidad del tanque en litros. null = atributo fuelCapacity del equipo */
  capacity: number | null
  /** Encendido/apagado */
  on: string
  off: string
  invert: boolean
  onColor: SensorColor | null
  offColor: SensorColor | null
  /** Valores numéricos: color por debajo de low, entre low y high, por encima de high */
  low: number | null
  high: number | null
  lowColor: SensorColor | null
  midColor: SensorColor | null
  highColor: SensorColor | null
}

export const EMPTY_GAUGE_CONFIG: GaugeConfig = {
  source: '',
  label: '',
  icon: null,
  hidden: false,
  type: null,
  unit: '',
  decimals: null,
  scale: null,
  offset: null,
  min: null,
  max: null,
  mode: null,
  capacity: null,
  on: '',
  off: '',
  invert: false,
  onColor: null,
  offColor: null,
  low: null,
  high: null,
  lowColor: null,
  midColor: null,
  highColor: null,
}

export interface SlotDef {
  /** Nombre del instrumento en el editor */
  title: string
  /** Nombre que se muestra si no se carga otro */
  label: string
  /** null = se elige (indicadores agregados) */
  kind: IndicatorType | null
  /** Fuente cuando no se elige ninguna (texto para el editor); null = no se puede cambiar la fuente */
  auto: string | null
  /** Datos predeterminados de Traccar que se ofrecen primero para este instrumento */
  suggested: string[]
}

export const GAUGE_SLOTS: Record<FixedSlot, SlotDef> = {
  speed: { title: 'Velocímetro', label: 'Velocidad', kind: 'number', auto: 'velocidad GPS', suggested: ['speed', 'obdSpeed'] },
  course: { title: 'Rumbo', label: 'Rumbo', kind: 'number', auto: null, suggested: [] },
  status: {
    title: 'Indicador de motor',
    label: 'Motor',
    kind: 'switch',
    auto: 'ignition',
    suggested: ['ignition', 'motion', 'charge', 'blocked', 'door', 'in1', 'in2', 'in3', 'in4', 'out1', 'out2'],
  },
  fuel: { title: 'Combustible', label: 'Combustible', kind: 'number', auto: 'fuelLevel o fuel', suggested: ['fuelLevel', 'fuel'] },
  temp: {
    title: 'Temperatura 1',
    label: 'Temp. 1',
    kind: 'number',
    auto: 'temp1',
    suggested: ['temp1', 'temp2', 'temp3', 'temp4', 'coolantTemp', 'deviceTemp'],
  },
  // Sin dato automático: se muestra recién cuando se elige uno
  temp2: {
    title: 'Temperatura 2',
    label: 'Temp. 2',
    kind: 'number',
    auto: null,
    suggested: ['temp2', 'temp3', 'temp4', 'temp1', 'coolantTemp', 'deviceTemp'],
  },
  odometer: {
    title: 'Odómetro',
    label: 'Odómetro total',
    kind: 'number',
    auto: 'odometer o totalDistance',
    suggested: ['odometer', 'totalDistance', 'obdOdometer', 'tripOdometer'],
  },
  hours: { title: 'Horas de motor', label: 'Horas motor', kind: 'number', auto: 'hours', suggested: ['hours'] },
}

/** Definición de un instrumento; los agregados toman el nombre del dato */
export const slotDef = (slot: GaugeSlot, c: GaugeConfig): SlotDef =>
  isExtraSlot(slot)
    ? { title: 'Indicador agregado', label: standardLabel(c.source) ?? (c.source || 'Dato'), kind: null, auto: null, suggested: [] }
    : GAUGE_SLOTS[slot]

/** Los que se pueden ocultar (el odómetro siempre se muestra; los agregados se quitan) */
export const isHideable = (slot: GaugeSlot) => slot !== 'odometer' && !isExtraSlot(slot)

/** Unidad en la que se muestra cada instrumento numérico */
export const gaugeUnit = (slot: GaugeSlot, c: GaugeConfig, source: string) => {
  if (isExtraSlot(slot)) return c.unit
  switch (slot) {
    case 'speed':
      return 'km/h'
    case 'course':
      return '°'
    case 'temp':
    case 'temp2':
      return '°C'
    case 'odometer':
      return 'km'
    case 'hours':
      return 'h'
    case 'fuel':
      return fuelMode(c, source) === 'percent' ? '%' : 'l'
    case 'status':
      return ''
  }
}

/** Velocidad GPS de la posición (no es un atributo): la ofrece la plataforma como fuente "speed" */
export const GPS_SPEED = 'speed'

/** Conversión por defecto de los datos de Traccar a la unidad del instrumento */
const SOURCE_SCALE: Record<string, number> = {
  odometer: 0.001,
  totalDistance: 0.001,
  obdOdometer: 0.001,
  tripOdometer: 0.001,
  distance: 0.001,
  hours: 1 / 3_600_000,
}

export const defaultScale = (source: string) => SOURCE_SCALE[source] ?? 1

/** Fuentes de combustible que informan litros (Teltonika io84); el resto se toma como porcentaje */
const LITER_SOURCES = new Set(['fuel', 'io84'])

export const fuelMode = (c: GaugeConfig, source: string): FuelMode =>
  c.mode ?? (LITER_SOURCES.has(source) ? 'liters' : 'percent')

// Nombres de atributo que define Traccar (el resto son datos crudos del equipo o atributos calculados)
const TRACCAR_KEYS = new Set([
  'speed',
  'ignition',
  'motion',
  'charge',
  'blocked',
  'door',
  'armed',
  'alarm',
  'event',
  'status',
  'power',
  'battery',
  'batteryLevel',
  'fuel',
  'fuelLevel',
  'fuelUsed',
  'fuelConsumption',
  'odometer',
  'totalDistance',
  'distance',
  'obdSpeed',
  'obdOdometer',
  'tripOdometer',
  'hours',
  'rpm',
  'engineLoad',
  'coolantTemp',
  'throttle',
  'deviceTemp',
  'humidity',
  'sat',
  'hdop',
  'pdop',
  'rssi',
  'input',
  'output',
])
export const isTraccarKey = (key: string) => TRACCAR_KEYS.has(key) || /^(in|out|adc|temp)\d+$/.test(key)

const FIELDS = Object.keys(EMPTY_GAUGE_CONFIG) as (keyof GaugeConfig)[]
const attr = (slot: GaugeSlot, field: keyof GaugeConfig) => `gauge.${slot}.${field}`

export function readGaugeConfig(attributes: Record<string, unknown>, slot: GaugeSlot): GaugeConfig {
  const get = (field: keyof GaugeConfig) => attributes[attr(slot, field)]
  const icon = get('icon')
  const type = get('type')
  const mode = get('mode')
  const decimals = number(get('decimals'))
  return {
    source: text(get('source')),
    label: text(get('label')),
    icon: isSensorIconId(icon) ? icon : null,
    hidden: flag(get('hidden')),
    type: type === 'number' || type === 'switch' ? type : null,
    unit: text(get('unit')),
    decimals: decimals === null ? null : Math.min(6, Math.max(0, Math.round(decimals))),
    scale: number(get('scale')),
    offset: number(get('offset')),
    min: number(get('min')),
    max: number(get('max')),
    mode: mode === 'percent' || mode === 'liters' ? mode : null,
    capacity: number(get('capacity')),
    on: text(get('on')),
    off: text(get('off')),
    invert: flag(get('invert')),
    onColor: color(get('onColor')),
    offColor: color(get('offColor')),
    low: number(get('low')),
    high: number(get('high')),
    lowColor: color(get('lowColor')),
    midColor: color(get('midColor')),
    highColor: color(get('highColor')),
  }
}

/** Indicadores agregados de la unidad, en orden */
export function extraSlots(attributes: Record<string, unknown>): ExtraSlot[] {
  const slots = new Set<ExtraSlot>()
  for (const name of Object.keys(attributes)) {
    const m = /^gauge\.(ind\d+)\.source$/.exec(name)
    if (m && text(attributes[name])) slots.add(m[1] as ExtraSlot)
  }
  return [...slots].sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)))
}

/** Próximo id libre para un indicador agregado */
export const nextExtraSlot = (used: string[]): ExtraSlot =>
  `ind${Math.max(0, ...used.filter(isExtraSlot).map((s) => Number(s.slice(3)))) + 1}`

/**
 * Atributos a guardar para un instrumento: los campos vacíos se borran.
 * config null = volver a lo automático (o quitar un indicador agregado).
 */
export function gaugeConfigPatch(slot: GaugeSlot, c: GaugeConfig | null): Record<string, string | number | boolean | null> {
  const source = c?.source.trim() ?? ''
  // Un indicador agregado sin dato no se puede mostrar: se quita
  if (!c || (isExtraSlot(slot) && !source)) return Object.fromEntries(FIELDS.map((f) => [attr(slot, f), null]))
  const extra = isExtraSlot(slot)
  return {
    [attr(slot, 'source')]: source || null,
    [attr(slot, 'label')]: c.label.trim() || null,
    [attr(slot, 'icon')]: c.icon,
    [attr(slot, 'hidden')]: c.hidden || null,
    [attr(slot, 'type')]: extra ? c.type : null,
    [attr(slot, 'unit')]: (extra && c.unit.trim()) || null,
    [attr(slot, 'decimals')]: extra ? c.decimals : null,
    // La conversión solo tiene sentido con una fuente elegida
    [attr(slot, 'scale')]: source ? c.scale : null,
    [attr(slot, 'offset')]: source ? c.offset : null,
    [attr(slot, 'min')]: c.min,
    [attr(slot, 'max')]: c.max,
    [attr(slot, 'mode')]: source ? c.mode : null,
    [attr(slot, 'capacity')]: c.capacity,
    [attr(slot, 'on')]: c.on.trim() || null,
    [attr(slot, 'off')]: c.off.trim() || null,
    [attr(slot, 'invert')]: c.invert || null,
    [attr(slot, 'onColor')]: c.onColor,
    [attr(slot, 'offColor')]: c.offColor,
    [attr(slot, 'low')]: c.low,
    [attr(slot, 'high')]: c.high,
    [attr(slot, 'lowColor')]: c.low === null ? null : c.lowColor,
    [attr(slot, 'midColor')]: c.midColor,
    [attr(slot, 'highColor')]: c.high === null ? null : c.highColor,
  }
}

/** Valor crudo de una fuente en una posición */
export const sourceValue = (position: Position, source: string): unknown =>
  source === GPS_SPEED ? position.speedKmh : position.attributes[source]

/** Valor numérico convertido (crudo × escala + desplazamiento); null si la posición no lo trae */
export function numericReading(position: Position, source: string, c: GaugeConfig): number | null {
  const raw = sourceValue(position, source)
  const n = typeof raw === 'boolean' ? (raw ? 1 : 0) : number(raw)
  if (n === null) return null
  // La velocidad GPS ya viene en km/h
  const scale = source === GPS_SPEED ? (c.scale ?? 1) : (c.scale ?? defaultScale(source))
  return n * scale + (c.offset ?? 0)
}

/** Valor de encendido/apagado: booleano o número distinto de 0; respeta la lógica invertida */
export function switchReading(position: Position, source: string, c: GaugeConfig): boolean | null {
  const raw = sourceValue(position, source)
  const n = typeof raw === 'boolean' ? raw : number(raw) === null ? null : number(raw) !== 0
  if (n === null) return null
  return c.invert ? !n : n
}

/** Tipo de un indicador agregado: el elegido o, si no, según el valor que manda el equipo */
export const indicatorType = (c: GaugeConfig, raw: unknown): IndicatorType =>
  c.type ?? (typeof raw === 'boolean' ? 'switch' : 'number')

const hasRanges = (c: GaugeConfig) =>
  c.low !== null || c.high !== null || c.lowColor !== null || c.midColor !== null || c.highColor !== null

const paint = (c: SensorColor | null) => (c === 'none' ? null : c)

/** Color hexadecimal según los rangos configurados; null = sin rangos (el instrumento usa los suyos) */
const rangeHex = (value: number, c: GaugeConfig) =>
  hasRanges(c) ? (SENSOR_COLOR_CLASSES[rangeColor(value, c) ?? 'none'].hex ?? null) : null

// ---------------------------------------------------------------- Lecturas para el panel

export interface SpeedReading {
  label: string
  kmh: number
  max: number
  /** null = colores por defecto del velocímetro */
  color: string | null
}

/** Indicador al lado del velocímetro: motor, rumbo o uno agregado */
export interface IndicatorReading {
  slot: GaugeSlot
  label: string
  icon: SensorIconId | null
  /** Encendido/apagado: estado; null en los numéricos o si la posición no trae el dato */
  active: boolean | null
  text: string
  color: SensorColor | null
}

export interface FuelReading {
  label: string
  percent: number | null
  liters: number | null
  capacity: number | null
  color: string | null
}

export interface TempReading {
  label: string
  celsius: number
  min: number
  max: number
}

export interface OdometerReading {
  label: string
  icon: SensorIconId | null
  km: number | null
  /** De dónde sale: equipo, GPS o el dato elegido */
  source: string | null
}

export interface HoursReading {
  label: string
  ms: number | null
}

/** null = oculto */
export function speedReading(unit: Unit, position: Position): SpeedReading | null {
  const c = readGaugeConfig(unit.attributes, 'speed')
  if (c.hidden) return null
  const kmh = c.source ? Math.max(0, numericReading(position, c.source, c) ?? 0) : position.speedKmh
  return { label: c.label || GAUGE_SLOTS.speed.label, kmh, max: c.max && c.max > 0 ? c.max : 140, color: rangeHex(kmh, c) }
}

/** Rumbo: solo nombre y visibilidad (el valor y la brújula salen de la posición). null = oculto */
export function courseLabel(unit: Unit): string | null {
  const c = readGaugeConfig(unit.attributes, 'course')
  return c.hidden ? null : c.label || GAUGE_SLOTS.course.label
}

function switchIndicator(slot: GaugeSlot, label: string, c: GaugeConfig, active: boolean | null): IndicatorReading {
  const text = active === null ? '—' : active ? c.on || 'Encendido' : c.off || 'Apagado'
  const color = active ? paint(c.onColor ?? 'green') : active === false ? paint(c.offColor) : null
  return { slot, label, icon: c.icon, active, text, color }
}

/** Indicador de motor. null = oculto */
export function statusReading(unit: Unit, position: Position): IndicatorReading | null {
  const c = readGaugeConfig(unit.attributes, 'status')
  if (c.hidden) return null
  const label = c.label || GAUGE_SLOTS.status.label
  if (c.source) return switchIndicator('status', label, c, switchReading(position, c.source, c))
  const ignition = position.ignition
  return switchIndicator('status', label, c, ignition === null ? null : c.invert ? !ignition : ignition)
}

/** Indicador agregado */
export function extraReading(unit: Unit, position: Position, slot: ExtraSlot): IndicatorReading {
  const c = readGaugeConfig(unit.attributes, slot)
  const label = c.label || slotDef(slot, c).label
  const raw = sourceValue(position, c.source)
  if (indicatorType(c, raw) === 'switch') return switchIndicator(slot, label, c, switchReading(position, c.source, c))
  const value = numericReading(position, c.source, c)
  if (value === null) {
    // Texto (por ejemplo un estado calculado): tal cual
    const shown = typeof raw === 'string' && raw.trim() ? raw.trim() : '—'
    return { slot, label, icon: c.icon, active: null, text: shown, color: null }
  }
  const n = value.toLocaleString('es-AR', { maximumFractionDigits: c.decimals ?? 1 })
  return { slot, label, icon: c.icon, active: null, text: c.unit ? `${n} ${c.unit}` : n, color: paint(rangeColor(value, c)) }
}

/** null = oculto o sin datos */
export function fuelReading(unit: Unit, position: Position): FuelReading | null {
  const c = readGaugeConfig(unit.attributes, 'fuel')
  if (c.hidden) return null
  const capacity = c.capacity ?? unit.fuelCapacityLiters ?? position.fuelCapacityLiters
  let percent = position.fuelPercent
  let liters = position.fuelLiters
  if (c.source) {
    const value = numericReading(position, c.source, c)
    const percentMode = fuelMode(c, c.source) === 'percent'
    percent = percentMode ? value : null
    liters = percentMode ? null : value
  }
  if (percent === null && liters === null) return null
  const shown = percent ?? liters!
  return { label: c.label || GAUGE_SLOTS.fuel.label, percent, liters, capacity, color: rangeHex(shown, c) }
}

/** Las dos barras de temperatura del panel */
export type TempSlot = 'temp' | 'temp2'

/**
 * null = oculto o sin datos. La primera barra toma temp1 si no se eligió dato; la segunda solo aparece
 * con un dato elegido (muchos equipos informan un temp2 que nadie pidió ver).
 */
export function tempReading(unit: Unit, position: Position, slot: TempSlot = 'temp'): TempReading | null {
  const c = readGaugeConfig(unit.attributes, slot)
  if (c.hidden) return null
  if (slot === 'temp2' && !c.source) return null
  const celsius = c.source ? numericReading(position, c.source, c) : position.temp1
  if (celsius === null) return null
  const min = c.min ?? -30
  const max = c.max !== null && c.max > min ? c.max : Math.max(80, min + 10)
  return { label: c.label || GAUGE_SLOTS[slot].label, celsius, min, max }
}

export function odometerReading(unit: Unit, position: Position): OdometerReading {
  const c = readGaugeConfig(unit.attributes, 'odometer')
  const label = c.label || GAUGE_SLOTS.odometer.label
  if (!c.source) return { label, icon: c.icon, km: position.totalDistanceKm, source: position.odometerSource }
  return { label, icon: c.icon, km: numericReading(position, c.source, c), source: c.source }
}

/** null = oculto */
export function hoursReading(unit: Unit, position: Position): HoursReading | null {
  const c = readGaugeConfig(unit.attributes, 'hours')
  if (c.hidden) return null
  const label = c.label || GAUGE_SLOTS.hours.label
  if (!c.source) return { label, ms: position.engineHoursMs }
  const hours = numericReading(position, c.source, c)
  return { label, ms: hours === null ? null : hours * 3_600_000 }
}
