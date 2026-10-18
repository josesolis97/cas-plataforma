import type { VehicleAlert } from '../../api/types'

const TYPES: Record<string, string> = {
  alarm: 'Alarma',
  deviceOverspeed: 'Exceso de velocidad',
  geofenceEnter: 'Entrada a geocerca',
  geofenceExit: 'Salida de geocerca',
  ignitionOn: 'Encendido',
  ignitionOff: 'Apagado',
  deviceOffline: 'Unidad sin conexión',
  deviceOnline: 'Unidad en línea',
  deviceUnknown: 'Unidad desconocida',
  deviceFuelDrop: 'Caída de combustible',
  deviceMoving: 'Unidad en movimiento',
  deviceStopped: 'Unidad detenida',
  maintenance: 'Mantenimiento',
  driverChanged: 'Cambio de conductor',
  commandResult: 'Resultado de comando',
}
const ALARMS: Record<string, string> = {
  sos: 'SOS / pánico',
  powerCut: 'Corte de alimentación',
  tow: 'Remolque',
  tampering: 'Manipulación',
  removing: 'Dispositivo removido',
  jamming: 'Interferencia',
  accident: 'Accidente',
  lowBattery: 'Batería baja',
  overspeed: 'Exceso de velocidad',
}
const CHANNELS: Record<string, string> = {
  web: 'en la app',
  firebase: 'push',
  mail: 'correo',
  sms: 'SMS',
  telegram: 'Telegram',
}

/** Human label in Spanish; the vendor name never appears. */
export function alertLabel(a: VehicleAlert): { title: string; channels: string } {
  const desc = a.description?.trim()
  let title = desc && !/traccar/i.test(desc) ? desc : (TYPES[a.type] ?? 'Otra alerta')
  if (title !== desc && a.type === 'alarm') {
    const names = a.alarms.map((k) => ALARMS[k]).filter(Boolean)
    if (names.length) title = `${title}: ${names.join(', ')}`
  }
  const channels = a.channels.map((c) => CHANNELS[c]).filter(Boolean).join(', ')
  return { title, channels }
}
