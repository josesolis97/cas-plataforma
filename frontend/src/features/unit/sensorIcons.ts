import {
  Activity,
  BatteryCharging,
  BatteryMedium,
  BatteryWarning,
  Bell,
  BellRing,
  BusFront,
  CarFront,
  Caravan,
  Cctv,
  CircleGauge,
  Clock,
  Cog,
  Container,
  Cylinder,
  DoorClosed,
  DoorOpen,
  Droplet,
  Droplets,
  Fan,
  Forklift,
  Fuel,
  Gauge,
  Hourglass,
  IdCard,
  KeyRound,
  Lightbulb,
  LightbulbOff,
  Link,
  Lock,
  LockOpen,
  LogIn,
  LogOut,
  Milestone,
  Mountain,
  OctagonX,
  Package,
  PackageOpen,
  Plug,
  PlugZap,
  Power,
  PowerOff,
  Route,
  Satellite,
  ShieldCheck,
  ShieldOff,
  Signal,
  Siren,
  Snowflake,
  Thermometer,
  ThermometerSnowflake,
  ThermometerSun,
  Timer,
  ToggleLeft,
  ToggleRight,
  Tractor,
  TriangleAlert,
  Truck,
  Unlink,
  UserRound,
  Weight,
  Zap,
  ZapOff,
  type LucideIcon,
} from 'lucide-react'
import type { SensorKind } from '@/api'

/** Ícono por tipo de sensor, cuando el equipo no tiene uno elegido */
const KIND_ICONS: Record<SensorKind, LucideIcon> = {
  power: Plug,
  battery: BatteryMedium,
  signal: Signal,
  satellite: Satellite,
  altitude: Mountain,
  temperature: Thermometer,
  humidity: Droplets,
  fuel: Fuel,
  engine: Cog,
  speed: Gauge,
  distance: Milestone,
  input: LogIn,
  output: LogOut,
  door: DoorOpen,
  lock: Lock,
  driver: UserRound,
  analog: Activity,
}

export const SENSOR_ICON_GROUPS = [
  'Vehículo',
  'Carga y acople',
  'Motor y eléctrico',
  'Combustible',
  'Frío',
  'Recorrido',
  'Seguridad',
  'General',
] as const
export type SensorIconGroup = (typeof SENSOR_ICON_GROUPS)[number]

/**
 * Íconos que se pueden elegir para un sensor o un instrumento, con su forma activa e inactiva
 * (los valores numéricos usan la activa). Los id quedan guardados en los equipos: no cambiarlos.
 */
export const SENSOR_ICON_OPTIONS = [
  { id: 'truck', group: 'Vehículo', label: 'Camión', on: Truck, off: Truck },
  { id: 'trailer', group: 'Vehículo', label: 'Semirremolque', on: Caravan, off: Caravan },
  { id: 'tractor', group: 'Vehículo', label: 'Tractor', on: Tractor, off: Tractor },
  { id: 'bus', group: 'Vehículo', label: 'Colectivo', on: BusFront, off: BusFront },
  { id: 'car', group: 'Vehículo', label: 'Utilitario', on: CarFront, off: CarFront },
  { id: 'forklift', group: 'Vehículo', label: 'Autoelevador', on: Forklift, off: Forklift },

  { id: 'hitch', group: 'Carga y acople', label: 'Enganche', on: Link, off: Unlink },
  { id: 'container', group: 'Carga y acople', label: 'Contenedor', on: Container, off: Container },
  { id: 'cargo', group: 'Carga y acople', label: 'Carga', on: PackageOpen, off: Package },
  { id: 'door', group: 'Carga y acople', label: 'Puerta', on: DoorOpen, off: DoorClosed },
  { id: 'lock', group: 'Carga y acople', label: 'Candado', on: LockOpen, off: Lock },
  { id: 'weight', group: 'Carga y acople', label: 'Peso', on: Weight, off: Weight },

  { id: 'ignition', group: 'Motor y eléctrico', label: 'Contacto', on: KeyRound, off: KeyRound },
  { id: 'engine', group: 'Motor y eléctrico', label: 'Motor', on: Cog, off: Cog },
  { id: 'rpm', group: 'Motor y eléctrico', label: 'RPM', on: CircleGauge, off: CircleGauge },
  { id: 'engineTemp', group: 'Motor y eléctrico', label: 'Temp. motor', on: ThermometerSun, off: ThermometerSun },
  { id: 'battery', group: 'Motor y eléctrico', label: 'Batería', on: BatteryMedium, off: BatteryWarning },
  { id: 'charging', group: 'Motor y eléctrico', label: 'Alternador', on: BatteryCharging, off: BatteryWarning },
  { id: 'plug', group: 'Motor y eléctrico', label: 'Alimentación', on: PlugZap, off: Plug },
  { id: 'energy', group: 'Motor y eléctrico', label: 'Energía', on: Zap, off: ZapOff },
  { id: 'power', group: 'Motor y eléctrico', label: 'Encendido', on: Power, off: PowerOff },

  { id: 'fuel', group: 'Combustible', label: 'Surtidor', on: Fuel, off: Fuel },
  { id: 'tank', group: 'Combustible', label: 'Tanque', on: Cylinder, off: Cylinder },
  { id: 'drop', group: 'Combustible', label: 'Consumo', on: Droplet, off: Droplet },

  { id: 'cold', group: 'Frío', label: 'Frío', on: Snowflake, off: Snowflake },
  { id: 'reefer', group: 'Frío', label: 'Temp. caja', on: ThermometerSnowflake, off: ThermometerSnowflake },
  { id: 'thermometer', group: 'Frío', label: 'Temperatura', on: Thermometer, off: Thermometer },
  { id: 'humidity', group: 'Frío', label: 'Humedad', on: Droplets, off: Droplets },
  { id: 'fan', group: 'Frío', label: 'Ventilador', on: Fan, off: Fan },

  { id: 'speed', group: 'Recorrido', label: 'Velocidad', on: Gauge, off: Gauge },
  { id: 'odometer', group: 'Recorrido', label: 'Odómetro', on: Milestone, off: Milestone },
  { id: 'route', group: 'Recorrido', label: 'Ruta', on: Route, off: Route },
  { id: 'hours', group: 'Recorrido', label: 'Horas', on: Hourglass, off: Hourglass },
  { id: 'timer', group: 'Recorrido', label: 'Tiempo', on: Timer, off: Timer },
  { id: 'clock', group: 'Recorrido', label: 'Reloj', on: Clock, off: Clock },

  { id: 'alarm', group: 'Seguridad', label: 'Alarma', on: BellRing, off: Bell },
  { id: 'panic', group: 'Seguridad', label: 'Pánico', on: Siren, off: Siren },
  { id: 'security', group: 'Seguridad', label: 'Seguridad', on: ShieldCheck, off: ShieldOff },
  { id: 'cutoff', group: 'Seguridad', label: 'Corte de motor', on: OctagonX, off: Power },
  { id: 'warning', group: 'Seguridad', label: 'Advertencia', on: TriangleAlert, off: TriangleAlert },
  { id: 'camera', group: 'Seguridad', label: 'Cámara', on: Cctv, off: Cctv },
  { id: 'driver', group: 'Seguridad', label: 'Chofer', on: IdCard, off: IdCard },

  { id: 'switch', group: 'General', label: 'Interruptor', on: ToggleRight, off: ToggleLeft },
  { id: 'light', group: 'General', label: 'Luz', on: Lightbulb, off: LightbulbOff },
  { id: 'input', group: 'General', label: 'Entrada', on: LogIn, off: LogIn },
  { id: 'output', group: 'General', label: 'Salida', on: LogOut, off: LogOut },
  { id: 'analog', group: 'General', label: 'Valor', on: Activity, off: Activity },
] as const satisfies { id: string; group: SensorIconGroup; label: string; on: LucideIcon; off: LucideIcon }[]

export type SensorIconId = (typeof SENSOR_ICON_OPTIONS)[number]['id']

export const isSensorIconId = (v: unknown): v is SensorIconId => SENSOR_ICON_OPTIONS.some((o) => o.id === v)

/** Ícono elegido (en su forma activa o inactiva) o, si no hay, el del tipo de sensor */
export function sensorIcon(kind: SensorKind, icon: SensorIconId | null, active: boolean | null): LucideIcon {
  const option = SENSOR_ICON_OPTIONS.find((o) => o.id === icon)
  if (option) return active === false ? option.off : option.on
  if (kind === 'door') return active === false ? DoorClosed : DoorOpen
  return KIND_ICONS[kind]
}
