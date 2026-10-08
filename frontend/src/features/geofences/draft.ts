import type { Geofence, GeofenceArea, GeofenceInput, GeofenceShape } from '@/api'
import { GEOFENCE_DEFAULT_COLOR } from '@/components/map/geofences'

/** Colores sugeridos; el primero es el que se usa cuando la geocerca no tiene color */
export const GEOFENCE_COLORS = [
  GEOFENCE_DEFAULT_COLOR,
  '#2563eb',
  '#0891b2',
  '#16a34a',
  '#ca8a04',
  '#ea580c',
  '#dc2626',
  '#db2777',
]

/** Geocerca en edición (nueva o existente) */
export interface GeofenceDraft {
  id: number | null
  name: string
  description: string
  /** null = sin color propio (se ve con el color por defecto) */
  color: string | null
  shape: GeofenceShape
  area: GeofenceArea | null
  /** Texto del campo; vacío = valor por defecto del servidor */
  lineWidthM: string
}

export const newDraft = (): GeofenceDraft => ({
  id: null,
  name: '',
  description: '',
  color: GEOFENCE_COLORS[0],
  shape: 'polygon',
  area: null,
  lineWidthM: '',
})

export const draftFrom = (g: Geofence): GeofenceDraft => ({
  id: g.id,
  name: g.name,
  description: g.description ?? '',
  color: g.color,
  shape: g.shape,
  area: g.area,
  lineWidthM: g.lineWidthM ? String(g.lineWidthM) : '',
})

export const draftInput = (d: GeofenceDraft, area: GeofenceArea): GeofenceInput => {
  const width = Number(d.lineWidthM.replace(',', '.'))
  return {
    name: d.name.trim(),
    description: d.description.trim() || null,
    color: d.color,
    area,
    lineWidthM: Number.isFinite(width) && width > 0 ? width : null,
  }
}
