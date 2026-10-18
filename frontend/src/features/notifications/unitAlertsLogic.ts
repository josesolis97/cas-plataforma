import type { VehicleAlert } from '../../api/types'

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
