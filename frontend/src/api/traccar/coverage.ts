import type { AlertRule } from '../types'
import type { TraccarNotification } from './mappers'

// Pure rules for deciding whether a notification covers a global alert rule (no network).

export const listOf = (v: unknown) =>
  typeof v === 'string' && v ? v.split(',').map((s) => s.trim()).filter(Boolean) : []

export const channelsOf = (n: TraccarNotification) => n.notificators.split(',').map((c) => c.trim())

/** Legacy SMS notifications left by the old external-alerts feature: not shown nor touched */
export const isLegacyChannel = (n: TraccarNotification) => n.attributes?.channel === 'whatsapp'

/**
 * Covers the global rule: same type, in-app channel and, for alarms, the requested alarms.
 * Only always:true notifications count; per-vehicle (always:false) ones never switch the global toggle on.
 */
export function coversRule(n: TraccarNotification, rule: AlertRule) {
  if (!n.always || isLegacyChannel(n) || n.type !== rule.type || !channelsOf(n).includes('web')) return false
  if (!rule.alarms) return true
  const alarms = listOf(n.attributes?.alarms)
  return alarms.length === 0 || rule.alarms.every((a) => alarms.includes(a))
}

/**
 * An admin's always:false notification of the same type exists, so enabling the global rule could
 * deliver twice. Alarm rules also need the alarm lists to intersect (an empty list means every alarm).
 */
export function mayOverlap(rule: AlertRule, notifications: TraccarNotification[]) {
  return notifications.some((n) => {
    if (n.always || isLegacyChannel(n) || n.type !== rule.type) return false
    if (!rule.alarms) return true
    const alarms = listOf(n.attributes?.alarms)
    return alarms.length === 0 || rule.alarms.some((a) => alarms.includes(a))
  })
}

/** Marca de los avisos que crea esta plataforma, para poder apagarlos sin tocar los configurados en Traccar */
export const MANAGED_BY = 'plataforma-gps'

/** La creó esta plataforma para esta alerta (las anteriores a alertKey se reconocen por el tipo) */
export const isManaged = (n: TraccarNotification, rule: AlertRule) =>
  n.type === rule.type &&
  n.attributes?.managedBy === MANAGED_BY &&
  !isLegacyChannel(n) &&
  (n.attributes.alertKey === rule.key || (n.attributes.alertKey === undefined && !rule.alarms))
