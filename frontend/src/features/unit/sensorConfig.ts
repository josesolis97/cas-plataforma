import { standardSensorDef, type Position, type Sensor } from '@/api'
import { isSensorColor, type SensorColor } from './sensorColors'
import { isSensorIconId, type SensorIconId } from './sensorIcons'

// Cómo se muestra cada sensor en una unidad: nombre, ícono, textos y visibilidad.
// Se guarda en los atributos del equipo en Traccar, una clave por campo, para que también
// se pueda leer y corregir desde la web de Traccar:
//   sensor.in1.label = Puerta de carga
//   sensor.in1.icon = door
//   sensor.in1.on = Abierta    sensor.in1.off = Cerrada
//   sensor.in1.invert = true   sensor.in2.hidden = true
//
// Además de los sensores que la plataforma ya reconoce (entradas, salidas, tensión…), se puede
// mostrar cualquier otro atributo del equipo (adc1, io200…) como sensor personalizado:
//   sensor.adc1.type = number   (o "switch": encendido/apagado, activo si el valor no es 0)
//   sensor.adc1.unit = l        sensor.adc1.scale = 12.5   sensor.adc1.offset = -3
//   sensor.adc1.decimals = 1
// El valor que se muestra es crudo × scale + offset.
//
// Colores (green, red, amber, blue, violet o none):
//   sensor.door.onColor = red      sensor.door.offColor = green   (encendido / apagado)
//   sensor.power.low = 11.5        sensor.power.high = 14.8       (valores numéricos: rangos)
//   sensor.power.lowColor = red    sensor.power.midColor = green  sensor.power.highColor = amber

export type SensorType = 'number' | 'switch'

export interface SensorConfig {
  /** Vacío = nombre por defecto ("Entrada 1") */
  label: string
  icon: SensorIconId | null
  /** Texto cuando está activo / inactivo; vacío = el por defecto */
  on: string
  off: string
  /** El equipo informa 1 cuando el sensor está inactivo (por ejemplo, contacto normalmente cerrado) */
  invert: boolean
  /** No se muestra en el panel de la unidad */
  hidden: boolean
  /** Solo sensores personalizados: cómo se interpreta el valor. null = según lo que mande el equipo */
  type: SensorType | null
  unit: string
  scale: number | null
  offset: number | null
  decimals: number | null
  /** Encendido / apagado: color de cada estado. null = el por defecto (activo verde, inactivo sin color) */
  onColor: SensorColor | null
  offColor: SensorColor | null
  /** Valores numéricos: por debajo de low, entre low y high, por encima de high */
  low: number | null
  high: number | null
  lowColor: SensorColor | null
  midColor: SensorColor | null
  highColor: SensorColor | null
}

export const EMPTY_SENSOR_CONFIG: SensorConfig = {
  label: '',
  icon: null,
  on: '',
  off: '',
  invert: false,
  hidden: false,
  type: null,
  unit: '',
  scale: null,
  offset: null,
  decimals: null,
  onColor: null,
  offColor: null,
  low: null,
  high: null,
  lowColor: null,
  midColor: null,
  highColor: null,
}

const FIELDS = Object.keys(EMPTY_SENSOR_CONFIG) as (keyof SensorConfig)[]
const attr = (key: string, field: keyof SensorConfig) => `sensor.${key}.${field}`
const CONFIG_ATTR = new RegExp(`^sensor\\.([^.]+)\\.(${FIELDS.join('|')})$`)

// Lectura de atributos del equipo (también los usa la configuración de instrumentos)
export const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
// Desde la web de Traccar los atributos se cargan como texto
export const flag = (v: unknown) => v === true || v === 'true'
export const number = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v.replace(',', '.')) : NaN
  return Number.isFinite(n) ? n : null
}

export const color = (v: unknown) => (isSensorColor(v) ? v : null)

export function readSensorConfig(attributes: Record<string, unknown>, key: string): SensorConfig {
  const get = (field: keyof SensorConfig) => attributes[attr(key, field)]
  const icon = get('icon')
  const type = get('type')
  const decimals = number(get('decimals'))
  return {
    label: text(get('label')),
    icon: isSensorIconId(icon) ? icon : null,
    on: text(get('on')),
    off: text(get('off')),
    invert: flag(get('invert')),
    hidden: flag(get('hidden')),
    type: type === 'number' || type === 'switch' ? type : null,
    unit: text(get('unit')),
    scale: number(get('scale')),
    offset: number(get('offset')),
    decimals: decimals === null ? null : Math.min(6, Math.max(0, Math.round(decimals))),
    onColor: color(get('onColor')),
    offColor: color(get('offColor')),
    low: number(get('low')),
    high: number(get('high')),
    lowColor: color(get('lowColor')),
    midColor: color(get('midColor')),
    highColor: color(get('highColor')),
  }
}

/** Claves de sensores que tienen alguna configuración guardada en la unidad */
export function configuredSensorKeys(attributes: Record<string, unknown>): string[] {
  const keys = new Set<string>()
  for (const name of Object.keys(attributes)) {
    const m = CONFIG_ATTR.exec(name)
    if (m) keys.add(m[1])
  }
  return [...keys]
}

/** Nombre por defecto de un dato que la plataforma reconoce (rpm → RPM); null si no lo reconoce */
export const standardLabel = (key: string) => standardSensorDef(key)?.label ?? null

/** ¿Es un atributo que la plataforma no reconoce y se muestra solo porque un administrador lo configuró? */
export const isCustomSensorKey = (key: string) => standardSensorDef(key) === null

/**
 * Atributos a guardar para un sensor: los campos vacíos se borran (null) para no dejar basura.
 * config null = quitar toda la configuración del sensor.
 */
export function sensorConfigPatch(key: string, c: SensorConfig | null): Record<string, string | number | boolean | null> {
  if (!c) return Object.fromEntries(FIELDS.map((f) => [attr(key, f), null]))
  const custom = isCustomSensorKey(key)
  return {
    [attr(key, 'label')]: c.label.trim() || null,
    [attr(key, 'icon')]: c.icon,
    [attr(key, 'on')]: c.on.trim() || null,
    [attr(key, 'off')]: c.off.trim() || null,
    [attr(key, 'invert')]: c.invert || null,
    [attr(key, 'hidden')]: c.hidden || null,
    // El tipo marca que el atributo es un sensor personalizado: sin él no se mostraría
    [attr(key, 'type')]: custom ? (c.type ?? 'number') : null,
    [attr(key, 'unit')]: (custom && c.unit.trim()) || null,
    [attr(key, 'scale')]: custom ? c.scale : null,
    [attr(key, 'offset')]: custom ? c.offset : null,
    [attr(key, 'decimals')]: custom ? c.decimals : null,
    [attr(key, 'onColor')]: c.onColor,
    [attr(key, 'offColor')]: c.offColor,
    [attr(key, 'low')]: c.low,
    [attr(key, 'high')]: c.high,
    // Sin el límite, el color de ese rango no se usa
    [attr(key, 'lowColor')]: c.low === null ? null : c.lowColor,
    [attr(key, 'midColor')]: c.midColor,
    [attr(key, 'highColor')]: c.high === null ? null : c.highColor,
  }
}

/** Sensor a partir de un atributo cualquiera del equipo, según su configuración */
export function customSensor(key: string, raw: unknown, c: SensorConfig): Sensor | null {
  const label = key
  const n = typeof raw === 'boolean' ? (raw ? 1 : 0) : number(raw)
  const type = c.type ?? (typeof raw === 'boolean' ? 'switch' : 'number')
  if (type === 'switch') {
    if (n === null) return null
    return { key, label, kind: 'input', value: n !== 0 }
  }
  if (n === null) {
    // Texto: se muestra tal cual
    return typeof raw === 'string' && raw.trim() ? { key, label, kind: 'analog', value: raw.trim() } : null
  }
  const value = n * (c.scale ?? 1) + (c.offset ?? 0)
  return { key, label, kind: 'analog', value, unit: c.unit || undefined, decimals: c.decimals ?? 2 }
}

/** Todos los sensores de una posición: los que la plataforma reconoce y los personalizados de la unidad */
export function positionSensors(position: Position, unitAttributes: Record<string, unknown>): Sensor[] {
  const custom = configuredSensorKeys(unitAttributes)
    .filter((key) => isCustomSensorKey(key) && key in position.attributes)
    .flatMap((key) => customSensor(key, position.attributes[key], readSensorConfig(unitAttributes, key)) ?? [])
  return custom.length ? [...position.sensors, ...custom] : position.sensors
}

export function defaultSensorTexts(sensor: Pick<Sensor, 'kind'>) {
  return sensor.kind === 'door' ? { on: 'Abierta', off: 'Cerrada' } : { on: 'Activo', off: 'Inactivo' }
}

export interface SensorView {
  sensor: Sensor
  config: SensorConfig
  label: string
  /** Solo para sensores de encendido/apagado; null en los demás */
  active: boolean | null
  text: string
  /** Color según el estado o el rango configurado; null = sin color */
  color: SensorColor | null
}

/** Color de un valor numérico según los rangos configurados */
export function rangeColor(
  value: number,
  c: Pick<SensorConfig, 'low' | 'high' | 'lowColor' | 'midColor' | 'highColor'>,
): SensorColor | null {
  if (c.low !== null && value < c.low) return c.lowColor
  if (c.high !== null && value > c.high) return c.highColor
  return c.midColor
}

const paint = (c: SensorColor | null) => (c === 'none' ? null : c)

export function viewSensor(sensor: Sensor, config: SensorConfig): SensorView {
  const label = config.label || sensor.label
  if (typeof sensor.value === 'boolean') {
    const active = config.invert ? !sensor.value : sensor.value
    const defaults = defaultSensorTexts(sensor)
    const text = active ? config.on || defaults.on : config.off || defaults.off
    const color = paint(active ? (config.onColor ?? 'green') : config.offColor)
    return { sensor, config, label, active, text, color }
  }
  if (typeof sensor.value === 'string') return { sensor, config, label, active: null, text: sensor.value, color: null }
  const n = sensor.value.toLocaleString('es-AR', { maximumFractionDigits: sensor.decimals ?? 0 })
  const color = paint(rangeColor(sensor.value, config))
  return { sensor, config, label, active: null, text: sensor.unit ? `${n} ${sensor.unit}` : n, color }
}

/** Sensores de una posición con la configuración de la unidad, incluidos los ocultos */
export const sensorViews = (unitAttributes: Record<string, unknown>, position: Position) =>
  positionSensors(position, unitAttributes).map((s) => viewSensor(s, readSensorConfig(unitAttributes, s.key)))

/** Sensores que se muestran (sin los ocultos), con sus nombres y textos */
export const visibleSensorViews = (unitAttributes: Record<string, unknown>, position: Position) =>
  sensorViews(unitAttributes, position).filter((v) => !v.config.hidden)
