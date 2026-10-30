import type { LngLatBoundsLike } from 'maplibre-gl'

/** Caja [suroeste, noreste] de una lista de [lng, lat]; sirve para fitBounds sin cargar maplibre-gl */
export function boundsOf(points: ReadonlyArray<readonly [number, number]>): LngLatBoundsLike | null {
  if (points.length === 0) return null
  let west = Infinity
  let south = Infinity
  let east = -Infinity
  let north = -Infinity
  for (const [lng, lat] of points) {
    if (lng < west) west = lng
    if (lng > east) east = lng
    if (lat < south) south = lat
    if (lat > north) north = lat
  }
  return [
    [west, south],
    [east, north],
  ]
}
