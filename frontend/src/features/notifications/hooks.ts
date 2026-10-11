import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { api, type AlertRule, type WebAlert } from '@/api'
import { useSession } from '@/features/auth/hooks'
import { GEOFENCE_ALERT_RULES } from '@/features/geofences/hooks'
import { disablePush, enablePush, pushSupport, refreshPush, storedPush } from './push'

/** Alertas que se pueden activar desde el panel; cada una agrupa una o más notificaciones de Traccar */
export interface AlertGroup {
  key: string
  label: string
  hint: string
  rules: AlertRule[]
  /** Se puede pedir por WhatsApp. Las muy frecuentes no: cada mensaje tiene costo. */
  whatsapp?: boolean
}

export const ALERT_GROUPS: AlertGroup[] = [
  {
    key: 'sos',
    label: 'SOS / pánico',
    hint: 'Botón de pánico del equipo',
    rules: [{ key: 'sos', type: 'alarm', alarms: ['sos'] }],
    whatsapp: true,
  },
  {
    key: 'security',
    label: 'Alarmas de seguridad',
    hint: 'Corte de alimentación, remolque, manipulación, inhibidor, accidente',
    rules: [
      { key: 'security', type: 'alarm', alarms: ['powerCut', 'tow', 'tampering', 'removing', 'jamming', 'accident'] },
    ],
    whatsapp: true,
  },
  {
    key: 'overspeed',
    label: 'Exceso de velocidad',
    hint: 'Según el límite cargado en cada unidad',
    rules: [{ key: 'overspeed', type: 'deviceOverspeed' }],
    whatsapp: true,
  },
  {
    key: 'geofence',
    label: 'Entrada y salida de geocercas',
    hint: 'Las geocercas asignadas a cada unidad',
    rules: GEOFENCE_ALERT_RULES,
    whatsapp: true,
  },
  {
    key: 'fuel',
    label: 'Caída de combustible',
    hint: 'Posible robo de combustible',
    rules: [{ key: 'fuelDrop', type: 'deviceFuelDrop' }],
    whatsapp: true,
  },
  {
    key: 'ignition',
    label: 'Encendido y apagado de motor',
    hint: 'Llegan muchas: cada arranque y cada parada',
    rules: [
      { key: 'ignitionOn', type: 'ignitionOn' },
      { key: 'ignitionOff', type: 'ignitionOff' },
    ],
  },
  {
    key: 'offline',
    label: 'Unidad sin conexión',
    hint: 'Llegan muchas: cada corte de señal del equipo',
    rules: [{ key: 'offline', type: 'deviceOffline' }],
  },
]

const ALL_RULES = ALERT_GROUPS.flatMap((g) => g.rules)

export interface AlertGroupState {
  enabled: boolean
  /** Alguna regla del grupo se configuró en Traccar: desde acá no se apaga */
  external: boolean
  /** Alguna regla activa no tiene el canal push */
  withoutPush: boolean
  /** Todas las reglas del grupo tienen aviso por WhatsApp */
  whatsapp: boolean
}

export function groupState(group: AlertGroup, alerts: WebAlert[]): AlertGroupState {
  const mine = alerts.filter((a) => group.rules.some((r) => r.key === a.key))
  const on = mine.filter((a) => a.enabled)
  return {
    enabled: mine.length > 0 && on.length === mine.length,
    external: on.some((a) => !a.managed),
    withoutPush: on.some((a) => !a.push),
    whatsapp: mine.length > 0 && mine.every((a) => a.whatsapp),
  }
}

export const useAlerts = () =>
  useQuery({ queryKey: ['web-alerts', 'all'], queryFn: () => api.getWebAlerts(ALL_RULES) })

export function useSetAlertGroup() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ group, enabled, alerts }: { group: AlertGroup; enabled: boolean; alerts: WebAlert[] }) => {
      const state = new Map(alerts.map((a) => [a.key, a]))
      // Al activar, solo las que faltan; al apagar, solo las creadas desde acá
      const todo = group.rules.filter((r) => {
        const a = state.get(r.key)
        return enabled ? !a?.enabled : a?.enabled && a.managed
      })
      await Promise.all(todo.map((r) => api.setWebAlert(r, enabled)))
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['web-alerts'] }),
  })
}

export function useSetWhatsAppGroup() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ group, enabled, alerts }: { group: AlertGroup; enabled: boolean; alerts: WebAlert[] }) => {
      const state = new Map(alerts.map((a) => [a.key, a]))
      const todo = group.rules.filter((r) => (state.get(r.key)?.whatsapp ?? false) !== enabled)
      await Promise.all(todo.map((r) => api.setWhatsAppAlert(r, enabled)))
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['web-alerts'] }),
  })
}

/** Celular del usuario para los avisos por WhatsApp */
export function useSetPhone() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: api.updatePhone,
    onSuccess: (user) => qc.setQueryData(['session'], user),
  })
}

export const useTestWhatsApp = () => useMutation({ mutationFn: api.sendTestWhatsApp })

/** Push en este dispositivo: estado, activar y desactivar */
export function usePush() {
  const user = useSession().data
  const qc = useQueryClient()
  const support = pushSupport()
  const [enabled, setEnabled] = useState(() => (user ? storedPush(user.id) !== null : false))
  const blocked = support === 'ok' && Notification.permission === 'denied'

  const toggle = useMutation({
    mutationFn: async (on: boolean) => {
      if (!user) return
      if (on) await enablePush(user.id)
      else await disablePush(user.id)
    },
    onSuccess: (_, on) => setEnabled(on),
    onSettled: () => qc.invalidateQueries({ queryKey: ['web-alerts'] }),
  })

  const test = useMutation({ mutationFn: api.sendTestPush })

  return { support, enabled, blocked, toggle, test }
}

/** Al abrir la app, mantiene al día el token push de este dispositivo */
export function usePushRefresh() {
  const userId = useSession().data?.id
  useEffect(() => {
    if (userId === undefined) return
    refreshPush(userId).catch((e: unknown) => console.warn('No se pudo renovar el push', e))
  }, [userId])
}
