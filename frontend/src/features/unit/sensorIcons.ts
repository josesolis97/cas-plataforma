import {
  Activity,
  BatteryMedium,
  Bell,
  BellRing,
  Cog,
  DoorClosed,
  DoorOpen,
  Droplets,
  Fan,
  Fuel,
  Gauge,
  Lightbulb,
  LightbulbOff,
  Lock,
  LockOpen,
  LogIn,
  LogOut,
  Milestone,
  Mountain,
  Package,
  PackageOpen,
  Plug,
  Power,
  PowerOff,
  Satellite,
  ShieldCheck,
  ShieldOff,
  Signal,
  Siren,
  Snowflake,
  Thermometer,
  ToggleLeft,
  ToggleRight,
  UserRound,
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

/** Íconos que se pueden elegir para entradas y salidas, con su forma activa e inactiva */
export const SENSOR_ICON_OPTIONS = [
  { id: 'door', label: 'Puerta', on: DoorOpen, off: DoorClosed },
  { id: 'cargo', label: 'Carga', on: PackageOpen, off: Package },
  { id: 'lock', label: 'Candado', on: LockOpen, off: Lock },
  { id: 'power', label: 'Encendido', on: Power, off: PowerOff },
  { id: 'switch', label: 'Interruptor', on: ToggleRight, off: ToggleLeft },
  { id: 'energy', label: 'Energía', on: Zap, off: ZapOff },
  { id: 'light', label: 'Luz', on: Lightbulb, off: LightbulbOff },
  { id: 'alarm', label: 'Alarma', on: BellRing, off: Bell },
  { id: 'panic', label: 'Pánico', on: Siren, off: Siren },
  { id: 'security', label: 'Seguridad', on: ShieldCheck, off: ShieldOff },
  { id: 'cold', label: 'Frío', on: Snowflake, off: Snowflake },
  { id: 'fan', label: 'Ventilador', on: Fan, off: Fan },
  { id: 'input', label: 'Entrada', on: LogIn, off: LogIn },
  { id: 'output', label: 'Salida', on: LogOut, off: LogOut },
] as const satisfies { id: string; label: string; on: LucideIcon; off: LucideIcon }[]

export type SensorIconId = (typeof SENSOR_ICON_OPTIONS)[number]['id']

export const isSensorIconId = (v: unknown): v is SensorIconId => SENSOR_ICON_OPTIONS.some((o) => o.id === v)

/** Ícono elegido (en su forma activa o inactiva) o, si no hay, el del tipo de sensor */
export function sensorIcon(kind: SensorKind, icon: SensorIconId | null, active: boolean | null): LucideIcon {
  const option = SENSOR_ICON_OPTIONS.find((o) => o.id === icon)
  if (option) return active === false ? option.off : option.on
  if (kind === 'door') return active === false ? DoorClosed : DoorOpen
  return KIND_ICONS[kind]
}
