import { LngLatBounds } from 'maplibre-gl'
import type { Geofence } from '@/api'

/** Color de las geocercas que no tienen "color" configurado en Traccar */
export const GEOFENCE_DEFAULT_COLOR = '#7c3aed'

export function geofenceBounds(g: Geofence) {
  const bounds = new LngLatBounds()
  const coords = g.geometry.type === 'Polygon' ? g.geometry.coordinates.flat() : g.geometry.coordinates
  for (const [lng, lat] of coords) bounds.extend([lng, lat])
  return bounds
}
