import type { WebAlert } from '../api/types'

// Shared gate for every global alert toggle (notifications menu and geofence alerts).

export const OVERLAP_HINT =
  'Tu administrador configuró alertas de este tipo para algunos vehículos; si activás esta, podrían llegarte dos veces.'
export const OVERLAP_CONFIRM =
  'Es posible que algunos vehículos ya reciban esta alerta y te llegue dos veces. ¿Activarla para todos igual?'

/** Only turning a possibly overlapping alert ON asks; turning it OFF never does */
export const needsOverlapConfirm = (enable: boolean, overlap: boolean) => enable && overlap

export const gateAlertWrite = (enable: boolean, overlap: boolean, confirmed: boolean): 'write' | 'confirm' =>
  needsOverlapConfirm(enable, overlap) && !confirmed ? 'confirm' : 'write'

/** Some of the alerts about to be switched on (still off, among `keys`) may overlap an admin rule */
export const overlapOnEnable = (alerts: WebAlert[], keys: string[]) =>
  alerts.some((a) => keys.includes(a.key) && !a.enabled && a.mayOverlap)
