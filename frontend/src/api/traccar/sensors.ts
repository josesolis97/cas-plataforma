import type { Sensor, SensorKind } from '../types'
import { validTemperature } from './teltonika'

// Atributos estándar de Traccar que se muestran como sensores. Solo aparecen los que el equipo
// informa. Los que ya tienen campo propio en Position (ignition, fuel, fuelLevel, temp1,
// odometer, totalDistance, hours) no van acá.

interface Def {
  label: string
  kind: SensorKind
  unit?: string
  decimals?: number
  /** Conversión del valor crudo (por ejemplo metros → km) */
  map?: (v: number) => number | null
}

const temperature = (v: number) => validTemperature(v)
const metersToKm = (v: number) => v / 1000

const NUMBERS: Record<string, Def> = {
  power: { label: 'Tensión', kind: 'power', unit: 'V', decimals: 1 },
  battery: { label: 'Batería', kind: 'battery', unit: 'V', decimals: 2 },
  batteryLevel: { label: 'Batería', kind: 'battery', unit: '%' },
  sat: { label: 'Satélites', kind: 'satellite' },
  hdop: { label: 'HDOP', kind: 'satellite', decimals: 1 },
  rssi: { label: 'Señal GSM', kind: 'signal' },
  temp2: { label: 'Temp. 2', kind: 'temperature', unit: '°C', decimals: 1, map: temperature },
  temp3: { label: 'Temp. 3', kind: 'temperature', unit: '°C', decimals: 1, map: temperature },
  temp4: { label: 'Temp. 4', kind: 'temperature', unit: '°C', decimals: 1, map: temperature },
  deviceTemp: { label: 'T. equipo', kind: 'temperature', unit: '°C', decimals: 1, map: temperature },
  humidity: { label: 'Humedad', kind: 'humidity', unit: '%' },
  rpm: { label: 'RPM', kind: 'engine' },
  coolantTemp: { label: 'T. motor', kind: 'temperature', unit: '°C' },
  engineLoad: { label: 'Carga', kind: 'engine', unit: '%' },
  throttle: { label: 'Pedal', kind: 'engine', unit: '%' },
  obdSpeed: { label: 'Vel. OBD', kind: 'speed', unit: 'km/h' },
  obdOdometer: { label: 'Odóm. OBD', kind: 'distance', unit: 'km', map: metersToKm },
  fuelConsumption: { label: 'Consumo', kind: 'fuel', unit: 'l/h', decimals: 1 },
  fuelUsed: { label: 'Consumido', kind: 'fuel', unit: 'l', decimals: 1 },
  dtcsNumber: { label: 'Fallas DTC', kind: 'engine' },
}

// Entradas y salidas digitales (in1, in2… out1, out2…): las que informe el equipo, sin límite de cantidad
const IO = /^(in|out)(\d+)$/

function ioSensors(a: Record<string, unknown>): Sensor[] {
  const found = Object.entries(a).flatMap(([key, value]) => {
    const m = IO.exec(key)
    if (!m || typeof value !== 'boolean') return []
    const input = m[1] === 'in'
    const n = Number(m[2])
    const sensor: Sensor = { key, label: `${input ? 'Entrada' : 'Salida'} ${n}`, kind: input ? 'input' : 'output', value }
    // Primero las entradas, después las salidas, cada una por número
    return [{ order: (input ? 0 : 1_000_000) + n, sensor }]
  })
  return found.sort((x, y) => x.order - y.order).map((x) => x.sensor)
}

const BOOLEANS: Record<string, Def> = {
  door: { label: 'Puerta', kind: 'door' },
  blocked: { label: 'Bloqueo', kind: 'lock' },
  armed: { label: 'Armado', kind: 'lock' },
  charge: { label: 'Cargando', kind: 'battery' },
}

export function toSensors(a: Record<string, unknown>, altitude: number | undefined): Sensor[] {
  const sensors: Sensor[] = []

  for (const [key, def] of Object.entries(NUMBERS)) {
    const raw = a[key]
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue
    // HDOP 0 = el equipo no lo calcula (ningún fix real tiene precisión perfecta)
    if (key === 'hdop' && raw === 0) continue
    const value = def.map ? def.map(raw) : raw
    if (value === null) continue
    sensors.push({ key, label: def.label, kind: def.kind, value, unit: def.unit, decimals: def.decimals })
  }

  if (typeof altitude === 'number' && altitude !== 0) {
    sensors.push({ key: 'altitude', label: 'Altitud', kind: 'altitude', value: altitude, unit: 'm' })
  }

  sensors.push(...ioSensors(a))
  for (const [key, def] of Object.entries(BOOLEANS)) {
    if (typeof a[key] === 'boolean') sensors.push({ key, label: def.label, kind: def.kind, value: a[key] })
  }

  const dtcs = a.dtcsCodes ?? a.dtcs
  if (typeof dtcs === 'string' && dtcs.trim()) {
    sensors.push({ key: 'dtcs', label: 'Cód. falla', kind: 'engine', value: dtcs.trim() })
  }

  const driver = a.driverUniqueId
  if (typeof driver === 'string' && driver) {
    sensors.push({ key: 'driverUniqueId', label: 'Chofer', kind: 'driver', value: driver })
  }

  return sensors
}

const OTHER_KEYS: Record<string, Pick<Def, 'label' | 'kind'>> = {
  altitude: { label: 'Altitud', kind: 'altitude' },
  dtcs: { label: 'Cód. falla', kind: 'engine' },
  driverUniqueId: { label: 'Chofer', kind: 'driver' },
}

/**
 * Nombre y tipo por defecto de un sensor que esta plataforma ya reconoce, aunque no esté reportando.
 * null = atributo desconocido: solo se muestra si un administrador lo configura (sensor personalizado).
 */
export function standardSensorDef(key: string): Pick<Sensor, 'label' | 'kind'> | null {
  const def = NUMBERS[key] ?? BOOLEANS[key] ?? OTHER_KEYS[key]
  if (def) return { label: def.label, kind: def.kind }
  const m = IO.exec(key)
  if (m) return m[1] === 'in' ? { label: `Entrada ${m[2]}`, kind: 'input' } : { label: `Salida ${m[2]}`, kind: 'output' }
  return null
}
