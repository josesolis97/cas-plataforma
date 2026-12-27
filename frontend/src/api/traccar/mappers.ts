import type {
  AuditAction,
  ConnectionStatus,
  Geofence,
  GeofenceInput,
  Driver,
  Group,
  MediaKind,
  MediaRef,
  Position,
  Unit,
  UnitEvent,
  UnitSummary,
  User,
} from '../types'
import { formatAddress } from './address'
import { toSensors } from './sensors'
import { teltonikaSensors, validTemperature } from './teltonika'
import { areaGeometry } from '@/lib/geo'
import { parseTraccarWkt, toTraccarWkt } from './wkt'

// Formas crudas de la API de Traccar 6.x (solo los campos que usamos).
export interface TraccarUser {
  id: number
  name: string
  email: string
  administrator: boolean
  readonly: boolean
  temporary?: boolean
  attributes?: Record<string, unknown>
}

export interface TraccarDevice {
  id: number
  name: string
  uniqueId: string
  status: string
  lastUpdate: string | null
  positionId: number
  groupId: number
  phone: string | null
  model: string | null
  category: string | null
  disabled: boolean
  attributes: Record<string, unknown>
}

export interface TraccarPosition {
  id: number
  protocol?: string
  deviceId: number
  fixTime: string
  serverTime: string
  latitude: number
  longitude: number
  speed: number
  course: number
  altitude: number
  valid: boolean
  address: string | null
  attributes: Record<string, unknown>
}

export interface TraccarEvent {
  id: number
  deviceId: number
  type: string
  eventTime: string
  positionId: number
  geofenceId: number
  attributes: Record<string, unknown>
}

const KNOTS_TO_KMH = 1.852

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null)
const nonZero = (v: number | null | undefined) => (v ? v : null)
/** Número cargado a mano como atributo: Traccar lo guarda como número o como texto */
const numeric = (v: unknown): number | null =>
  num(v) ?? (typeof v === 'string' && v.trim() !== '' ? num(Number(v.replace(',', '.'))) : null)

export interface TraccarAction {
  id: number
  actionTime: string
  address?: string | null
  userId: number
  userEmail?: string | null
  actionType: string
  objectType?: string | null
  objectId?: number | null
}

export const toAuditAction = (a: TraccarAction): AuditAction => ({
  id: a.id,
  time: a.actionTime,
  ip: a.address || null,
  userId: a.userId,
  userEmail: a.userEmail ?? '',
  actionType: a.actionType,
  objectType: a.objectType || null,
  objectId: a.objectId ?? null,
})

/** Same rule as cas-docs session.ts: boolean true, or a string that trims and lowercases to "true"; anything else is off */
const isCasTrips = (v: unknown): boolean => v === true || (typeof v === 'string' && v.trim().toLowerCase() === 'true')

export const toUser = (u: TraccarUser): User => ({
  id: u.id,
  name: u.name,
  email: u.email,
  admin: u.administrator,
  readonly: u.readonly,
  temporary: u.temporary === true,
  casTrips: isCasTrips(u.attributes?.casTrips),
})

export const toUnit = (d: TraccarDevice): Unit => ({
  id: d.id,
  name: d.name,
  uniqueId: d.uniqueId,
  status: (['online', 'offline'].includes(d.status) ? d.status : 'unknown') as ConnectionStatus,
  lastUpdate: d.lastUpdate,
  positionId: nonZero(d.positionId),
  groupId: nonZero(d.groupId),
  phone: d.phone || null,
  model: d.model || null,
  category: d.category || null,
  fuelCapacityLiters: nonZero(numeric(d.attributes?.fuelCapacity)),
  disabled: d.disabled,
  attributes: d.attributes ?? {},
})

export const toPosition = (p: TraccarPosition): Position => {
  const a = p.attributes ?? {}
  const odometer = num(a.odometer)
  const totalDistance = odometer ?? num(a.totalDistance)
  // Respaldo para Teltonika sin modelo configurado en Traccar (atributos crudos ioNN)
  const raw = p.protocol === 'teltonika' ? teltonikaSensors(a) : null
  // Queclink (gl200), mensajes OBD: Traccar guarda en "fuel" el nivel del tanque leído por OBD,
  // que es un porcentaje, no litros
  const obdFuelPercent = p.protocol === 'gl200' && a.type === 'OBD' ? num(a.fuel) : null
  return {
    id: p.id,
    unitId: p.deviceId,
    protocol: p.protocol || null,
    time: p.fixTime,
    serverTime: p.serverTime,
    lat: p.latitude,
    lng: p.longitude,
    speedKmh: (p.speed ?? 0) * KNOTS_TO_KMH,
    course: p.course ?? 0,
    altitude: p.altitude ?? 0,
    valid: p.valid,
    address: formatAddress(p.address),
    ignition: bool(a.ignition),
    motion: bool(a.motion),
    batteryLevel: num(a.batteryLevel),
    power: num(a.power),
    satellites: num(a.sat),
    totalDistanceKm: totalDistance === null ? null : totalDistance / 1000,
    odometerSource: odometer !== null ? 'device' : totalDistance !== null ? 'gps' : null,
    engineHoursMs: nonZero(num(a.hours)),
    fuelLiters: obdFuelPercent !== null ? null : (num(a.fuel) ?? raw?.fuelLiters ?? null),
    fuelPercent: num(a.fuelLevel) ?? obdFuelPercent ?? raw?.fuelPercent ?? null,
    fuelCapacityLiters: nonZero(numeric(a.fuelCapacity)),
    temp1: validTemperature(num(a.temp1)) ?? raw?.temp1 ?? null,
    sensors: toSensors(a, p.altitude),
    media: toMediaRefs(a),
    attributes: a,
  }
}

const MEDIA_KINDS: MediaKind[] = ['image', 'video', 'audio']
const isMediaKind = (v: unknown): v is MediaKind => MEDIA_KINDS.includes(v as MediaKind)

/** Traccar guarda el archivo recibido en el atributo "image", "video" o "audio" de la posición */
const toMediaRefs = (a: Record<string, unknown>): MediaRef[] =>
  MEDIA_KINDS.flatMap((kind) => (typeof a[kind] === 'string' && a[kind] ? [{ kind, file: a[kind] }] : []))

/** Evento "media": Traccar lo genera por cada archivo, con los atributos "media" (tipo) y "file" */
export const toMediaRef = (e: TraccarEvent): MediaRef | null =>
  e.type === 'media' && isMediaKind(e.attributes?.media) && typeof e.attributes.file === 'string' && e.attributes.file
    ? { kind: e.attributes.media, file: e.attributes.file }
    : null

export const toEvent = (e: TraccarEvent): UnitEvent => ({
  id: e.id,
  unitId: e.deviceId,
  type: e.type,
  time: e.eventTime,
  positionId: nonZero(e.positionId),
  geofenceId: nonZero(e.geofenceId),
  media: toMediaRef(e),
  attributes: e.attributes ?? {},
})

export interface TraccarGroup {
  id: number
  name: string
  groupId: number
  attributes: Record<string, unknown>
}

export interface TraccarGeofence {
  id: number
  name: string
  description: string | null
  area: string
  calendarId: number
  attributes: Record<string, unknown>
}

export interface TraccarDriver {
  id: number
  name: string
  uniqueId: string
  attributes: Record<string, unknown>
}

export const toDriver = (d: TraccarDriver): Driver => ({ id: d.id, name: d.name })

/** Atributo del grupo con los minutos del control de ralentí; el mismo nombre que lee la plantilla del aviso en el equipo */
export const IDLE_GROUP_ATTRIBUTE = 'ralentiMinutos'

/** Minutos válidos del control de ralentí (1 a 120); cualquier otro valor cuenta como desactivado */
export function parseIdleMinutes(v: unknown): number | undefined {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 120 ? n : undefined
}

export const toGroup = (g: TraccarGroup): Group => {
  const idleMinutes = parseIdleMinutes(g.attributes?.[IDLE_GROUP_ATTRIBUTE])
  return { id: g.id, name: g.name, parentId: nonZero(g.groupId), ...(idleMinutes !== undefined && { idleMinutes }) }
}


/** Devuelve null si el área no se puede interpretar (no se muestra en el mapa) */
export const toGeofence = (g: TraccarGeofence): Geofence | null => {
  const area = parseTraccarWkt(g.area ?? '')
  if (!area) return null
  return {
    id: g.id,
    name: g.name,
    description: g.description || null,
    shape: area.shape,
    area,
    geometry: areaGeometry(area),
    color: typeof g.attributes?.color === 'string' && g.attributes.color ? g.attributes.color : null,
    lineWidthM: nonZero(numeric(g.attributes?.polylineDistance)),
  }
}

/** Aplica los datos editados sobre la geocerca de Traccar, sin perder el resto de sus atributos */
export const fromGeofenceInput = (input: GeofenceInput, base?: TraccarGeofence): Omit<TraccarGeofence, 'id'> => {
  const attributes = { ...base?.attributes }
  if (input.color) attributes.color = input.color
  else delete attributes.color
  if (input.area.shape === 'line' && input.lineWidthM) attributes.polylineDistance = input.lineWidthM
  else delete attributes.polylineDistance
  return {
    calendarId: base?.calendarId ?? 0,
    name: input.name,
    description: input.description ?? '',
    area: toTraccarWkt(input.area),
    attributes,
  }
}

export interface TraccarNotification {
  id: number
  type: string
  always: boolean
  /** Canales separados por coma: web, mail, sms, firebase… */
  notificators: string
  description?: string
  calendarId?: number
  commandId?: number
  attributes: Record<string, unknown>
}

export interface TraccarSummary {
  startTime: string
  distance: number
  maxSpeed: number
  averageSpeed: number
  engineHours: number
  spentFuel: number
}

/** Suma las filas del reporte resumen (Traccar devuelve una por equipo, o por día con daily=true) */
export const toSummary = (rows: TraccarSummary[]): UnitSummary => {
  const fuel = rows.reduce((t, r) => t + (r.spentFuel || 0), 0)
  return {
    distanceKm: rows.reduce((t, r) => t + (r.distance || 0), 0) / 1000,
    maxSpeedKmh: Math.max(0, ...rows.map((r) => r.maxSpeed || 0)) * KNOTS_TO_KMH,
    averageSpeedKmh: (rows[0]?.averageSpeed ?? 0) * KNOTS_TO_KMH,
    engineHoursMs: rows.reduce((t, r) => t + (r.engineHours || 0), 0),
    spentFuelLiters: fuel > 0 ? fuel : null,
  }
}
