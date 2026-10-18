import type { VehicleAlert } from '../../api/types'
import { alertLabel } from './alertLabel'

export const SHARED_LINK_HINT = 'El cambio aplica a todos los usuarios que ven este vehículo.'
export const NO_ALERTS_TO_ASSIGN = 'No hay alertas para asignar a esta unidad. Pedile al administrador que las cree.'

/** Idempotent: nothing is written when the server already has the desired state (stale tab). */
export const planAlertToggle = (serverLinked: boolean, wantOn: boolean): 'link' | 'unlink' | 'noop' =>
  serverLinked === wantOn ? 'noop' : wantOn ? 'link' : 'unlink'

/** The ancestor ids are part of the key so an empty result for another chain is never reused. */
export const unitAlertsKey = (unitId: number, ancestorIds: number[]) => ['web-alerts', 'unit', unitId, ancestorIds] as const

export const unitAlertsEnabled = (open: boolean, groupsLoaded: boolean) => open && groupsLoaded

/** Nada asignable: sin filas on/off (las globales y las de grupo no tienen interruptor). */
export const unitAlertsEmpty = (alerts: VehicleAlert[]) => !alerts.some((a) => a.kind === 'on' || a.kind === 'off')

export const GLOBAL_CHIP = 'Aplica a todos los vehículos'
export const GROUP_CHIP = 'Por grupo'

export type AlertRowView = { chip: string } | { switch: true; on: boolean } | { state: 'Activa' | 'Inactiva' }

/** What a row renders: chips never get a switch; readonly users see the state as text. */
export function alertRow(a: VehicleAlert, writer: boolean): AlertRowView {
  if (a.kind === 'global') return { chip: GLOBAL_CHIP }
  if (a.kind === 'byGroup') return { chip: GROUP_CHIP }
  const on = a.kind === 'on'
  return writer ? { switch: true, on } : { state: on ? 'Activa' : 'Inactiva' }
}

export type AlertsViewRow = {
  id: number
  title: string
  channels: string
  view: AlertRowView
  /** Solo las filas con interruptor */
  switchTitle?: string
}

/** Todo lo que renderiza la sección: filas, aviso de vínculo compartido y estado vacío. */
export function alertsView(rows: VehicleAlert[], writer: boolean) {
  const switchable = !unitAlertsEmpty(rows)
  return {
    showHint: writer && switchable,
    showEmpty: !switchable,
    rows: rows.map((a): AlertsViewRow => {
      const view = alertRow(a, writer)
      const { title, channels } = alertLabel(a)
      return {
        id: a.id,
        title,
        channels,
        view,
        ...('switch' in view && { switchTitle: view.on ? 'Quitar de esta unidad' : 'Asignar a esta unidad' }),
      }
    }),
  }
}
