import { listOf, MANAGED_BY } from './coverage'
import type { TraccarNotification } from './mappers'

// Reglas puras del control de ralentí por grupo (sin red).

/** Clave de la notificación de ralentí que crea esta plataforma */
export const IDLE_ALERT_KEY = 'idle'

/** Alarma de ralentí de Traccar (Teltonika IO 251 → alarm=idle) */
export const IDLE_ALARM = 'idle'

/**
 * Notificación por unidades o grupos (no global) que avisa la alarma de ralentí, nombrándola en su lista.
 * Una lista vacía (todas las alarmas) no cuenta: no es un aviso de ralentí y no se toca.
 */
export const isIdleNotification = (n: TraccarNotification) =>
  n.type === 'alarm' && !n.always && listOf(n.attributes?.alarms).includes(IDLE_ALARM)

export const isManagedIdle = (n: TraccarNotification) =>
  isIdleNotification(n) && n.attributes?.managedBy === MANAGED_BY && n.attributes?.alertKey === IDLE_ALERT_KEY

/** Cuerpo de la notificación que se crea cuando el usuario no tiene ninguna de ralentí */
export const newIdleNotification = (channels: string) => ({
  type: 'alarm',
  always: false,
  notificators: channels,
  attributes: { managedBy: MANAGED_BY, alertKey: IDLE_ALERT_KEY, alarms: IDLE_ALARM },
})

export type IdlePlan =
  /** Ya hay un aviso de ralentí vinculado al grupo: solo se guardan los minutos */
  | { kind: 'keep' }
  /** Vincular al grupo una notificación de ralentí del usuario que ya existe */
  | { kind: 'link'; notificationId: number }
  /** Crear la notificación de la plataforma y vincularla al grupo */
  | { kind: 'create' }
  /** Desvincular del grupo estas notificaciones de ralentí (puede ser ninguna) */
  | { kind: 'unlink'; notificationIds: number[] }

/**
 * Qué hacer con los avisos al activar (minutos) o desactivar (null) el ralentí de un grupo.
 * `linked`: notificaciones vinculadas al grupo; `mine`: las del usuario. Al activar se reutiliza un aviso existente
 * (primero el de la plataforma) para no duplicar los push; al desactivar se desvinculan todos los de ralentí del grupo.
 */
export function planGroupIdle(linked: TraccarNotification[], mine: TraccarNotification[], minutes: number | null): IdlePlan {
  const linkedIdle = linked.filter(isIdleNotification)
  if (minutes === null) return { kind: 'unlink', notificationIds: linkedIdle.map((n) => n.id) }
  if (linkedIdle.length > 0) return { kind: 'keep' }
  const reuse = mine.find(isManagedIdle) ?? mine.find(isIdleNotification)
  return reuse ? { kind: 'link', notificationId: reuse.id } : { kind: 'create' }
}
