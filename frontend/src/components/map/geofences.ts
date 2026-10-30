import type { Geofence } from '@/api'
import { boundsOf } from './bounds'

/** Color de las geocercas que no tienen "color" configurado en Traccar */
export const GEOFENCE_DEFAULT_COLOR = '#7c3aed'

export function geofenceBounds(g: Geofence) {
  const coords = g.geometry.type === 'Polygon' ? g.geometry.coordinates.flat() : g.geometry.coordinates
  return boundsOf(coords.map(([lng, lat]) => [lng, lat]))
}
