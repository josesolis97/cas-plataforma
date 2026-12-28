import dayjs from 'dayjs'
import 'dayjs/locale/es'
import relativeTime from 'dayjs/plugin/relativeTime'

dayjs.extend(relativeTime)
dayjs.locale('es')

export { dayjs }

export const formatSpeed = (kmh: number) => `${Math.round(kmh)} km/h`

export const formatDistance = (km: number) =>
  km < 1 ? `${Math.round(km * 1000)} m` : `${km.toLocaleString('es-AR', { maximumFractionDigits: 1 })} km`

export const formatDateTime = (iso: string | null | undefined) =>
  iso ? dayjs(iso).format('DD/MM/YYYY HH:mm:ss') : '—'

export const formatTime = (iso: string) => dayjs(iso).format('HH:mm:ss')

export const formatRelative = (iso: string | null | undefined) => (iso ? dayjs(iso).fromNow() : 'nunca')

export const formatDuration = (ms: number) => {
  const totalMin = Math.round(ms / 60_000)
  const h = Math.floor(totalMin / 60)
  const m = totalMin % 60
  return h ? `${h} h ${m} min` : `${m} min`
}

export const formatCoords = (lat: number, lng: number) => `${lat.toFixed(6)}, ${lng.toFixed(6)}`

/** Rumbo en grados → punto cardinal abreviado */
export const formatCourse = (deg: number) =>
  ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'][Math.round(((deg % 360) + 360) % 360 / 45) % 8]

export const EVENT_LABELS: Record<string, string> = {
  deviceOnline: 'Conectado',
  deviceOffline: 'Desconectado',
  deviceUnknown: 'Estado desconocido',
  deviceInactive: 'Inactivo',
  deviceMoving: 'En movimiento',
  deviceStopped: 'Detenido',
  deviceOverspeed: 'Exceso de velocidad',
  deviceFuelDrop: 'Caída de combustible',
  deviceFuelIncrease: 'Carga de combustible',
  geofenceEnter: 'Entró a geocerca',
  geofenceExit: 'Salió de geocerca',
  ignitionOn: 'Motor encendido',
  ignitionOff: 'Motor apagado',
  alarm: 'Alarma',
  maintenance: 'Mantenimiento',
  driverChanged: 'Cambio de conductor',
  commandResult: 'Respuesta a comando',
  textMessage: 'Mensaje de texto',
  media: 'Archivo multimedia',
  queuedCommandSent: 'Comando en cola enviado',
}

export const ALARM_LABELS: Record<string, string> = {
  sos: 'SOS',
  powerCut: 'Corte de alimentación',
  powerOff: 'Equipo apagado',
  tow: 'Remolque',
  lowBattery: 'Batería baja',
  lowPower: 'Alimentación baja',
  vibration: 'Vibración',
  movement: 'Movimiento',
  overspeed: 'Exceso de velocidad',
  tampering: 'Manipulación',
  removing: 'Remoción del equipo',
  jamming: 'Inhibidor detectado',
  accident: 'Accidente',
  hardBraking: 'Frenada brusca',
  hardAcceleration: 'Aceleración brusca',
  hardCornering: 'Giro brusco',
  door: 'Puerta',
  geofenceEnter: 'Entrada a geocerca',
  geofenceExit: 'Salida de geocerca',
  idle: 'Motor encendido sin movimiento',
}

/**
 * Texto de un evento. La alarma de ralentí se muestra sola, sin "Alarma:", y con los minutos del control del grupo
 * cuando se conocen ("Motor encendido sin movimiento hace más de 10 min").
 */
export const eventLabel = (type: string, attributes: Record<string, unknown> = {}, opts: { idleMinutes?: number } = {}) => {
  if (type === 'alarm' && attributes.alarm === 'idle') {
    return opts.idleMinutes ? `${ALARM_LABELS.idle} hace más de ${opts.idleMinutes} min` : ALARM_LABELS.idle
  }
  if (type === 'alarm' && typeof attributes.alarm === 'string') {
    return `Alarma: ${attributes.alarm
      .split(',')
      .map((a) => ALARM_LABELS[a] ?? a)
      .join(', ')}`
  }
  return EVENT_LABELS[type] ?? type
}

export const isCriticalEvent = (type: string) => type === 'alarm' || type === 'deviceOverspeed'

/** Antigüedad del último dato recibido: "Último dato hace 4 min" */
export const formatLastReport = (iso: string | null | undefined, now = Date.now()) => {
  if (!iso) return 'Sin datos'
  const ago = formatAgo(iso, now)
  return ago === 'ahora' ? 'Último dato ahora' : `Último dato hace ${ago}`
}

/** Tiempo transcurrido compacto: "ahora", "4 min", "3 h", "2 d" */
export const formatAgo = (iso: string | null | undefined, now = Date.now()) => {
  if (!iso) return '—'
  const min = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000))
  if (min < 1) return 'ahora'
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  if (h < 24) return `${h} h`
  return `${Math.floor(h / 24)} d`
}
