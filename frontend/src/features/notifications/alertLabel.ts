import type { VehicleAlert } from '../../api/types'
import { ALARM_LABELS, EVENT_LABELS } from '../../lib/format'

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
  let title = desc && !/traccar/i.test(desc) ? desc : (EVENT_LABELS[a.type] ?? 'Otra alerta')
  if (title !== desc && a.type === 'alarm') {
    const names = a.alarms.map((k) => ALARM_LABELS[k] ?? k)
    title = `${title}: ${names.length ? names.join(', ') : 'todas'}`
  }
  const channels = a.channels.map((c) => CHANNELS[c]).filter(Boolean).join(', ')
  return { title, channels }
}
