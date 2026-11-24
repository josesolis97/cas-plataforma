import type { OptionGroup } from '@/components/comboboxLogic'
import type { Geofence } from './service'

export const UNSUPPORTED_WARNING = 'Geometría no soportada: no se podrá verificar la visita'

export interface PlannedStop {
  key: number
  name: string
  /** false: the geofence shape cannot be evaluated (planned anyway, never reports a visit) */
  supported: boolean
}

/** Geofences still available to plan; unsupported ones stay selectable (the warning is shown once planned) */
export function geofenceOptions(geofences: readonly Geofence[], takenIds: readonly number[]): OptionGroup[] {
  return [
    {
      options: geofences
        .filter((g) => !takenIds.includes(g.id))
        .map((g) => ({ value: String(g.id), label: g.supported ? g.name : `${g.name} (geometría no soportada)` })),
    },
  ]
}
