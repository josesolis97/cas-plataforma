// Traccar guarda el área de las geocercas en WKT con el orden "lat lon" (al revés del estándar).
// Formas posibles: CIRCLE (lat lon, radio_m) · POLYGON ((lat lon, ...)) · LINESTRING (lat lon, ...)

import type { GeofenceArea, LngLat } from '../types'

const pairs = (text: string): LngLat[] =>
  text
    .split(',')
    .map((p) => p.trim().split(/\s+/).map(Number))
    .filter((p) => p.length >= 2 && p.every(Number.isFinite))
    .map(([lat, lng]) => [lng, lat])

/** Quita el último punto si repite el primero (los anillos se guardan abiertos) */
const openRing = (ring: LngLat[]) => {
  const [f, l] = [ring[0], ring.at(-1)!]
  return ring.length > 1 && f[0] === l[0] && f[1] === l[1] ? ring.slice(0, -1) : ring
}

/** Convierte el WKT de Traccar a un área (lng, lat). Devuelve null si no lo reconoce. */
export function parseTraccarWkt(wkt: string): GeofenceArea | null {
  const text = wkt.trim()
  const upper = text.toUpperCase()

  if (upper.startsWith('CIRCLE')) {
    const nums = text
      .replace(/CIRCLE|\(|\)|,/gi, ' ')
      .trim()
      .split(/\s+/)
      .map(Number)
    const [lat, lng, radius] = nums
    if (![lat, lng, radius].every(Number.isFinite) || radius <= 0) return null
    return { shape: 'circle', center: [lng, lat], radiusM: radius }
  }

  if (upper.startsWith('POLYGON')) {
    const rings = [...text.matchAll(/\(([^()]+)\)/g)].map((m) => openRing(pairs(m[1]))).filter((r) => r.length >= 3)
    return rings.length ? { shape: 'polygon', rings } : null
  }

  if (upper.startsWith('LINESTRING')) {
    const m = text.match(/\(([^()]+)\)/)
    const path = m ? pairs(m[1]) : []
    return path.length >= 2 ? { shape: 'line', path } : null
  }

  return null
}

// 6 decimales ≈ 10 cm: suficiente y evita textos larguísimos
const coord = (n: number) => String(Math.round(n * 1e6) / 1e6)
const point = ([lng, lat]: LngLat) => `${coord(lat)} ${coord(lng)}`

/** Área → WKT de Traccar */
export function toTraccarWkt(area: GeofenceArea): string {
  switch (area.shape) {
    case 'circle':
      return `CIRCLE (${point(area.center)}, ${Math.round(area.radiusM * 10) / 10})`
    case 'polygon':
      return `POLYGON (${area.rings.map((r) => `(${[...r, r[0]].map(point).join(', ')})`).join(', ')})`
    case 'line':
      return `LINESTRING (${area.path.map(point).join(', ')})`
  }
}
