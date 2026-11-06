import type { Geofence, GeofenceArea, GeofenceInput, GeofenceShape, LngLat } from '@/api'
import { GEOFENCE_DEFAULT_COLOR } from '@/components/map/geofences'
import type { AddressPlace } from '@/lib/addressSearch'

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
  /** Último lugar elegido en el buscador de direcciones (solo en pantalla, no se guarda) */
  anchor: LngLat | null
  /** Nombre que se completó solo con una dirección; mientras el nombre siga igual, otra dirección lo reemplaza */
  autoName: string | null
}

export const newDraft = (): GeofenceDraft => ({
  id: null,
  name: '',
  description: '',
  color: GEOFENCE_COLORS[0],
  shape: 'polygon',
  area: null,
  lineWidthM: '',
  anchor: null,
  autoName: null,
})

export const draftFrom = (g: Geofence): GeofenceDraft => ({
  id: g.id,
  name: g.name,
  description: g.description ?? '',
  color: g.color,
  shape: g.shape,
  area: g.area,
  lineWidthM: g.lineWidthM ? String(g.lineWidthM) : '',
  anchor: null,
  autoName: null,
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

/** Radio del círculo que se crea al elegir una dirección (se puede cambiar en "Radio (m)") */
export const DEFAULT_ADDRESS_CIRCLE_RADIUS_M = 100

/** Largo máximo del nombre de una geocerca en Traccar (el campo del editor tiene el mismo límite) */
const NAME_MAX_LENGTH = 128

const defaultCircle = (center: LngLat, radiusM = DEFAULT_ADDRESS_CIRCLE_RADIUS_M): GeofenceArea => ({
  shape: 'circle',
  center,
  radiusM,
})

/**
 * Aplica una dirección elegida: en un círculo ubica el centro (conserva el radio si ya había uno);
 * en polígonos y rutas no crea geometría. El nombre se completa si estaba vacío o si sigue siendo el que
 * se completó con la dirección anterior; un nombre escrito por el usuario no se toca.
 */
export const applyAddressToDraft = (d: GeofenceDraft, place: AddressPlace): GeofenceDraft => {
  const anchor: LngLat = [place.lon, place.lat]
  const area: GeofenceArea | null =
    d.shape === 'circle' ? defaultCircle(anchor, d.area?.shape === 'circle' ? d.area.radiusM : undefined) : d.area
  const replaceName = d.name.trim() === '' || (d.autoName !== null && d.name === d.autoName)
  const name = replaceName ? place.label.slice(0, NAME_MAX_LENGTH) : d.name
  return { ...d, area, anchor, name, autoName: replaceName ? name : null }
}

/** Cambia la forma y descarta lo dibujado; en un círculo, si ya se eligió una dirección, lo crea ahí */
export const changeDraftShape = (d: GeofenceDraft, shape: GeofenceShape): GeofenceDraft => ({
  ...d,
  shape,
  area: shape === 'circle' && d.anchor ? defaultCircle(d.anchor) : null,
})
