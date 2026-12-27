// Modelo de dominio de la plataforma. Las pantallas solo conocen estos tipos;
// cada backend (hoy Traccar, mañana el BFF propio) se adapta a ellos.

export interface User {
  id: number
  name: string
  email: string
  admin: boolean
  readonly: boolean
  /** Cuenta temporal que Traccar crea para quien abre un link compartido */
  temporary: boolean
  /** Atributo `casTrips` de Traccar: habilita Viajes y remitos. Misma regla estricta que cas-docs; el admin no la saltea */
  casTrips: boolean
}

/** Acción registrada por Traccar en su auditoría (solo administradores) */
export interface AuditAction {
  id: number
  time: string
  /** IP de origen que registró Traccar */
  ip: string | null
  userId: number
  userEmail: string
  /** login, logout, report, edit, link, unlink, create, remove, command, denied… */
  actionType: string
  objectType: string | null
  objectId: number | null
}

export interface ServerInfo {
  version: string
  center: { lat: number; lng: number }
  zoom: number
  timezone: string | null
  /** Mapa personalizado configurado en el servidor: URL de teselas con {x}, {y}, {z} */
  mapUrl: string | null
  /** Capa de mapa por defecto del servidor, con el id que usa Traccar (googleSatellite, osm…) */
  defaultMap: string | null
  /** Claves de proveedores de mapas cargadas como atributos del servidor */
  mapKeys: { google: string | null; mapTiler: string | null }
}

export type ConnectionStatus = 'online' | 'offline' | 'unknown'

export interface Unit {
  id: number
  name: string
  uniqueId: string
  status: ConnectionStatus
  lastUpdate: string | null
  positionId: number | null
  groupId: number | null
  phone: string | null
  model: string | null
  category: string | null
  /** Capacidad del tanque en litros (atributo "fuelCapacity" del equipo), para pasar litros a % */
  fuelCapacityLiters: number | null
  disabled: boolean
  attributes: Record<string, unknown>
}

export interface Position {
  id: number
  unitId: number
  /** Protocolo con el que reporta el equipo en Traccar (teltonika, gt06, gl200…) */
  protocol: string | null
  /** Hora del equipo (fix GPS), ISO 8601 */
  time: string
  serverTime: string
  lat: number
  lng: number
  speedKmh: number
  course: number
  altitude: number
  valid: boolean
  address: string | null
  ignition: boolean | null
  motion: boolean | null
  batteryLevel: number | null
  /** Tensión de alimentación externa, en voltios */
  power: number | null
  satellites: number | null
  /** Odómetro total en km: el del equipo si lo informa, si no el acumulado por GPS */
  totalDistanceKm: number | null
  /** De dónde sale totalDistanceKm */
  odometerSource: 'device' | 'gps' | null
  /** Horas de motor acumuladas, en ms */
  engineHoursMs: number | null
  /** Capacidad del tanque en litros si viene en la posición (atributo calculado); si no, ver Unit */
  fuelCapacityLiters: number | null
  /** Combustible en litros (atributo "fuel") */
  fuelLiters: number | null
  /** Nivel de combustible en % (atributo "fuelLevel") */
  fuelPercent: number | null
  /** Temperatura del sensor 1 en °C (atributo "temp1") */
  temp1: number | null
  /** Resto de sensores que informa el equipo (sin los que ya tienen campo propio) */
  sensors: Sensor[]
  /** Fotos, videos o audios que el equipo subió junto con esta posición (cámaras, DualCam…) */
  media: MediaRef[]
  attributes: Record<string, unknown>
}

export type MediaKind = 'image' | 'video' | 'audio'

/** Archivo multimedia tal como lo referencia una posición o un evento */
export interface MediaRef {
  kind: MediaKind
  /** Identificador del archivo en el servidor */
  file: string
}

/** Archivo multimedia listo para mostrar */
export interface MediaFile extends MediaRef {
  url: string
  time: string
  positionId: number | null
}

export type SensorKind =
  | 'power'
  | 'battery'
  | 'signal'
  | 'satellite'
  | 'altitude'
  | 'temperature'
  | 'humidity'
  | 'fuel'
  | 'engine'
  | 'speed'
  | 'distance'
  | 'input'
  | 'output'
  | 'door'
  | 'lock'
  | 'driver'
  /** Sensor personalizado con valor numérico (entrada analógica, dato crudo del equipo…) */
  | 'analog'

export interface Sensor {
  key: string
  label: string
  kind: SensorKind
  value: number | boolean | string
  unit?: string
  decimals?: number
}

/** Resumen de recorrido de un período */
export interface UnitSummary {
  distanceKm: number
  maxSpeedKmh: number
  averageSpeedKmh: number
  engineHoursMs: number
  /** Combustible consumido en litros, si el equipo lo permite calcular */
  spentFuelLiters: number | null
}

export interface DailySummary extends UnitSummary {
  /** Inicio del día, ISO 8601 */
  day: string
}

export interface UnitEvent {
  id: number
  unitId: number
  type: string
  time: string
  positionId: number | null
  geofenceId: number | null
  /** Archivo del evento "media" (foto o video recibido) */
  media: MediaRef | null
  attributes: Record<string, unknown>
}

export interface Group {
  id: number
  name: string
  /** Grupo padre (los grupos de Traccar se pueden anidar) */
  parentId: number | null
  /** Control de ralentí activado (atributo `ralentiMinutos` del grupo): minutos del aviso. Sin el campo: desactivado */
  idleMinutes?: number
}

export type GeofenceShape = 'circle' | 'polygon' | 'line'

/** [longitud, latitud], el orden de GeoJSON */
export type LngLat = [lng: number, lat: number]

/** Forma editable de una geocerca. Los anillos de los polígonos van abiertos (sin repetir el primer punto). */
export type GeofenceArea =
  | { shape: 'circle'; center: LngLat; radiusM: number }
  | { shape: 'polygon'; rings: LngLat[][] }
  | { shape: 'line'; path: LngLat[] }

export interface Geofence {
  id: number
  name: string
  description: string | null
  shape: GeofenceShape
  area: GeofenceArea
  /** Geometría en GeoJSON (lng, lat) para dibujar. Los círculos vienen convertidos a polígono. */
  geometry: GeoJSON.Polygon | GeoJSON.LineString
  color: string | null
  /** Rutas: distancia a la línea que todavía cuenta como "adentro", en metros (atributo polylineDistance) */
  lineWidthM: number | null
}

/** Datos para crear o modificar una geocerca */
export interface GeofenceInput {
  name: string
  description: string | null
  color: string | null
  area: GeofenceArea
  lineWidthM: number | null
}

/** Altas y bajas de asignaciones de una geocerca a unidades y grupos */
export interface GeofenceLinkChanges {
  geofenceId: number
  addUnits: number[]
  removeUnits: number[]
  addGroups: number[]
  removeGroups: number[]
}

/** Alerta que el usuario puede activar: un tipo de evento de Traccar, opcionalmente solo ciertas alarmas */
export interface AlertRule {
  /** Identifica la alerta entre las que crea esta plataforma */
  key: string
  type: string
  /** Solo para type "alarm": cuáles (sos, powerCut…). Sin esto, todas. */
  alarms?: string[]
}

/** Estado de una alerta: aviso en la app (WebSocket) y push en los dispositivos activados */
export interface WebAlert {
  key: string
  type: string
  enabled: boolean
  /** true si lo creó esta plataforma: se puede apagar desde acá. Si no, se configuró en Traccar. */
  managed: boolean
  /** También se manda como push a los dispositivos activados */
  push: boolean
  /** Hay una alerta del administrador para algunos vehículos: activar la global podría duplicarla */
  mayOverlap: boolean
}

/** Alerta existente vista desde un vehículo: global, por grupo o asignable (activa/inactiva) */
export interface VehicleAlert {
  id: number
  type: string
  description?: string
  alarms: string[]
  calendarId?: number
  commandId?: number
  channels: string[]
  /** always:true: aplica a todos los vehículos, sin interruptor */
  appliesToAll: boolean
  /** Vinculada por el grupo del vehículo o un ancestro (y no directamente) */
  byGroup: boolean
  /** Vinculada directamente al vehículo */
  linked: boolean
  kind: 'global' | 'byGroup' | 'on' | 'off'
}

export interface LiveUpdate {
  units?: Unit[]
  positions?: Position[]
  events?: UnitEvent[]
}

export type LiveSocketStatus = 'connecting' | 'open' | 'closed'

export interface LiveHandlers {
  onUpdate: (update: LiveUpdate) => void
  onStatus: (status: LiveSocketStatus) => void
}

export interface Driver {
  id: number
  name: string
}

export interface PlatformApi {
  getServerInfo(): Promise<ServerInfo>
  /** Devuelve null si no hay sesión activa */
  getSession(): Promise<User | null>
  login(user: string, password: string, code?: string): Promise<User>
  /** Abre una sesión de solo lectura con el token de un link compartido (reemplaza la sesión actual del navegador) */
  loginWithToken(token: string): Promise<User>
  logout(): Promise<void>
  /** Cambia la contraseña del usuario de la sesión; verifica antes la actual (falla con 401 si es incorrecta o con `totp_required` si la cuenta pide código) */
  changePassword(current: string, next: string, code?: string): Promise<void>
  getUnits(): Promise<Unit[]>
  /** Cambia atributos de la unidad sin tocar los demás; null borra el atributo */
  updateUnitAttributes(unitId: number, patch: Record<string, unknown>): Promise<Unit>
  getLatestPositions(): Promise<Position[]>
  getGroups(): Promise<Group[]>
  createGroup(name: string, parentId?: number | null): Promise<Group>
  /** Cambia nombre y/o grupo padre (`null` = sin padre); lo no indicado se conserva */
  updateGroup(id: number, patch: { name?: string; parentId?: number | null }): Promise<Group>
  deleteGroup(id: number): Promise<void>
  /**
   * Activa (minutos) o desactiva (null) el control de ralentí del grupo: vincula el aviso de alarma de ralentí
   * (lo crea si el usuario no tiene uno) y guarda los minutos en el grupo. Solo administradores
   */
  setGroupIdle(groupId: number, minutes: number | null): Promise<void>
  /** Unidades visibles y subgrupos de un grupo (`all` solo lo aceptan administradores y gerentes) */
  getGroupUsage(id: number, opts?: { all?: boolean }): Promise<{ devices: number; childGroups: number }>
  /** Cambia solo el grupo de la unidad (null = sin grupo) */
  setUnitGroup(unitId: number, groupId: number | null): Promise<Unit>
  getDrivers(): Promise<Driver[]>
  createDriver(name: string): Promise<Driver>
  renameDriver(id: number, name: string): Promise<Driver>
  deleteDriver(id: number): Promise<void>
  /** Conductores visibles vinculados a la unidad */
  getUnitDriverIds(unitId: number): Promise<number[]>
  /** Deja a lo sumo un conductor en la unidad (null = ninguno) */
  setUnitDriver(unitId: number, driverId: number | null): Promise<void>
  /** Desvincula solo a este conductor de la unidad; no toca a los demás */
  unlinkUnitDriver(unitId: number, driverId: number): Promise<void>
  /** Alertas visibles para la unidad, con la cadena de grupos ancestros ya resuelta por quien llama */
  getUnitAlerts(unitId: number, ancestorGroupIds: number[]): Promise<VehicleAlert[]>
  /** Vincula o desvincula una alerta existente de la unidad; no escribe si el servidor ya está en ese estado */
  setUnitAlert(unitId: number, notificationId: number, enabled: boolean): Promise<void>
  getGeofences(): Promise<Geofence[]>
  createGeofence(input: GeofenceInput): Promise<Geofence>
  updateGeofence(id: number, input: GeofenceInput): Promise<Geofence>
  deleteGeofence(id: number): Promise<void>
  /** Geocercas asignadas directamente a una unidad o a un grupo (sin las heredadas) */
  getLinkedGeofenceIds(target: { unitId: number } | { groupId: number }): Promise<number[]>
  updateGeofenceLinks(changes: GeofenceLinkChanges): Promise<void>
  /** Estado de cada alerta pedida para el usuario actual */
  getWebAlerts(rules: AlertRule[]): Promise<WebAlert[]>
  /** Crea (o borra) la notificación de la alerta, con aviso en la app y push */
  setWebAlert(rule: AlertRule, enabled: boolean): Promise<void>
  /** Suma el canal push a las alertas creadas antes de que existiera */
  upgradeAlertsToPush(): Promise<void>
  /** Guarda (o quita) el token push de este dispositivo en el usuario; Traccar le manda las alertas */
  addPushToken(token: string): Promise<void>
  removePushToken(token: string): Promise<void>
  /** Traccar manda un push de prueba a los dispositivos activados del usuario */
  sendTestPush(): Promise<void>
  getRoute(unitId: number, from: Date, to: Date): Promise<Position[]>
  /** Reporte de recorrido de Traccar: todas las posiciones del período, de la más vieja a la más nueva */
  getRouteReport(unitId: number, from: Date, to: Date, signal?: AbortSignal): Promise<Position[]>
  getEvents(unitId: number, from: Date, to: Date): Promise<UnitEvent[]>
  /** Eventos de varias unidades (o de un grupo con sus subgrupos, en un solo pedido) en el período, de los tipos pedidos, del más viejo al más nuevo */
  getFleetEvents(target: number[] | { groupId: number }, from: Date, to: Date, types: string[]): Promise<UnitEvent[]>
  /** Auditoría de acciones del servidor; solo administradores */
  getAuditActions(from: Date, to: Date): Promise<AuditAction[]>
  /** Resumen por día (solo los días con actividad), del más viejo al más nuevo */
  getDailySummary(unitId: number, from: Date, to: Date): Promise<DailySummary[]>
  geocode(lat: number, lng: number, signal?: AbortSignal): Promise<string | null>
  /** Fotos y videos de la unidad en el período, del más nuevo al más viejo */
  getMedia(unit: Unit, from: Date, to: Date): Promise<MediaFile[]>
  /** URL para mostrar o descargar un archivo multimedia de la unidad */
  mediaUrl(unit: Unit, file: string): string
  /** Abre el canal en tiempo real. Devuelve una función para cerrarlo. */
  connectLive(handlers: LiveHandlers): () => void
}

export class ApiError extends Error {
  readonly status: number
  /** network = no se llegó a la plataforma; unavailable = la plataforma no llega a Traccar (502/503/504) */
  readonly code: 'unauthorized' | 'totp_required' | 'network' | 'unavailable' | 'server'

  constructor(status: number, code: ApiError['code'], message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

/** Error por no poder hablar con el servidor (no por datos o permisos): conviene reintentar */
export const isUnreachable = (e: unknown): e is ApiError =>
  e instanceof ApiError && (e.code === 'network' || e.code === 'unavailable')
