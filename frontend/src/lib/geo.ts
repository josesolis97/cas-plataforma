import type { GeofenceArea, LngLat } from '@/api/types'

// Cálculos geodésicos sobre la esfera; alcanzan para geocercas de hasta cientos de km

const EARTH_RADIUS_M = 6_371_008.8
const RAD = Math.PI / 180

/** Punto a una distancia y rumbo (grados, 0 = norte) de otro */
export function destination([lng, lat]: LngLat, distanceM: number, bearingDeg: number): LngLat {
  const d = distanceM / EARTH_RADIUS_M
  const brng = bearingDeg * RAD
  const lat1 = lat * RAD
  const lng1 = lng * RAD
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(brng))
  const lng2 =
    lng1 + Math.atan2(Math.sin(brng) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2))
  return [lng2 / RAD, lat2 / RAD]
}

/** Distancia en metros entre dos puntos (haversine) */
export function distanceM([lng1, lat1]: LngLat, [lng2, lat2]: LngLat) {
  const dLat = (lat2 - lat1) * RAD
  const dLng = (lng2 - lng1) * RAD
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLng / 2) ** 2
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(a))
}

/** Polígono que aproxima un círculo geodésico */
export function circlePolygon(center: LngLat, radiusM: number, steps = 64): GeoJSON.Polygon {
  const ring: LngLat[] = []
  for (let i = 0; i < steps; i++) ring.push(destination(center, radiusM, (i / steps) * 360))
  ring.push(ring[0])
  return { type: 'Polygon', coordinates: [ring] }
}

const closeRing = (ring: LngLat[]): LngLat[] => [...ring, ring[0]]

/** Geometría GeoJSON para dibujar un área; los círculos van como polígono */
export function areaGeometry(area: GeofenceArea): GeoJSON.Polygon | GeoJSON.LineString {
  switch (area.shape) {
    case 'circle':
      return circlePolygon(area.center, area.radiusM)
    case 'polygon':
      return { type: 'Polygon', coordinates: area.rings.map(closeRing) }
    case 'line':
      return { type: 'LineString', coordinates: area.path }
  }
}

/** Un área está completa cuando se puede guardar */
export function isAreaComplete(area: GeofenceArea | null): area is GeofenceArea {
  if (!area) return false
  switch (area.shape) {
    case 'circle':
      return area.radiusM > 0
    case 'polygon':
      return (area.rings[0]?.length ?? 0) >= 3
    case 'line':
      return area.path.length >= 2
  }
}
