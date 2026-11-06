import type { GeoJSONSource } from 'maplibre-gl'
import { useEffect, useMemo, useRef } from 'react'
import type { Position } from '@/api'
import type { MatchedRoute } from '@/lib/matchRoute'
import { boundsOf } from './bounds'
import { ARROW_IMAGE } from './images'
import { removeLayers, useMapContext } from './context'
import { accentColor, FONT_BOLD } from './styles'

const SOURCES = { line: 'route-line', segments: 'route-segments', ends: 'route-ends', cursor: 'route-cursor' }
const L = {
  glow: 'route-glow',
  casing: 'route-casing',
  segments: 'route-segments',
  arrows: 'route-arrows',
  ends: 'route-ends',
  endsLabel: 'route-ends-label',
  cursor: 'route-cursor',
  cursorArrow: 'route-cursor-arrow',
}

const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] }

function buildData(positions: Position[], matched: MatchedRoute | null) {
  // Con el recorrido ajustado a las calles se dibuja ese; si no, los puntos GPS unidos en línea recta
  const coords = matched ? matched.line : positions.map((p) => [p.lng, p.lat])
  const line: GeoJSON.FeatureCollection =
    coords.length > 1
      ? { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: {} }] }
      : EMPTY

  // Un tramo por par de puntos, para colorear según la velocidad
  const segments: GeoJSON.FeatureCollection = {
    type: 'FeatureCollection',
    features: matched
      ? matched.segments.map((s) => ({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: s.coords },
          properties: { speed: s.speed },
        }))
      : positions.slice(1).map((p, i) => ({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: [[positions[i].lng, positions[i].lat], [p.lng, p.lat]] },
          properties: { speed: p.speedKmh },
        })),
  }

  const first = positions[0]
  const last = positions.at(-1)
  const ends: GeoJSON.FeatureCollection = {
    type: 'FeatureCollection',
    features:
      first && last
        ? [
            { type: 'Feature', geometry: { type: 'Point', coordinates: [first.lng, first.lat] }, properties: { kind: 'start', label: 'A' } },
            { type: 'Feature', geometry: { type: 'Point', coordinates: [last.lng, last.lat] }, properties: { kind: 'end', label: 'B' } },
          ]
        : [],
  }
  return { line, segments, ends }
}

const cursorData = (p: Position | undefined): GeoJSON.FeatureCollection =>
  p
    ? {
        type: 'FeatureCollection',
        features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [p.lng, p.lat] }, properties: { course: p.course } }],
      }
    : EMPTY

interface Props {
  positions: Position[]
  cursor: Position | undefined
  /** Recorrido ajustado a las calles; si falta se dibuja el original */
  matched?: MatchedRoute | null
}

export function RouteLayer({ positions, cursor, matched = null }: Props) {
  const mapCtx = useMapContext()
  const data = useMemo(() => buildData(positions, matched), [positions, matched])
  const latest = useRef({ data, cursor })
  useEffect(() => {
    latest.current = { data, cursor }
  })

  useEffect(() => {
    if (!mapCtx) return
    const { map } = mapCtx
    const d = latest.current.data
    const accent = accentColor()

    map.addSource(SOURCES.line, { type: 'geojson', data: d.line })
    map.addSource(SOURCES.segments, { type: 'geojson', data: d.segments })
    map.addSource(SOURCES.ends, { type: 'geojson', data: d.ends })
    map.addSource(SOURCES.cursor, { type: 'geojson', data: cursorData(latest.current.cursor) })

    // Resplandor suave + borde oscuro: el recorrido se lee bien sobre calles claras y sobre satélite
    map.addLayer({
      id: L.glow,
      type: 'line',
      source: SOURCES.line,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': accent, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 14, 16, 22], 'line-opacity': 0.3, 'line-blur': 6 },
    })
    map.addLayer({
      id: L.casing,
      type: 'line',
      source: SOURCES.line,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': '#05070b', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 7.5, 16, 12], 'line-opacity': 0.9 },
    })
    map.addLayer({
      id: L.segments,
      type: 'line',
      source: SOURCES.segments,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 4.5, 16, 7.5],
        'line-color': ['interpolate', ['linear'], ['get', 'speed'], 0, '#3b82f6', 40, '#22d3ee', 70, '#22c55e', 100, '#f59e0b', 130, '#ef4444'],
      },
    })
    map.addLayer({
      id: L.arrows,
      type: 'symbol',
      source: SOURCES.line,
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': 90,
        'icon-image': ARROW_IMAGE,
        'icon-size': 0.45,
        'icon-rotate': 90,
        'icon-allow-overlap': true,
      },
      paint: { 'icon-color': '#fff', 'icon-opacity': 0.9 },
    })
    map.addLayer({
      id: L.ends,
      type: 'circle',
      source: SOURCES.ends,
      paint: {
        'circle-radius': 11,
        'circle-color': ['match', ['get', 'kind'], 'start', '#22c55e', '#ef4444'],
        'circle-stroke-width': 2,
        'circle-stroke-color': '#05070b',
      },
    })
    map.addLayer({
      id: L.endsLabel,
      type: 'symbol',
      source: SOURCES.ends,
      layout: { 'text-field': ['get', 'label'], 'text-font': FONT_BOLD, 'text-size': 12, 'text-allow-overlap': true },
      paint: { 'text-color': '#fff' },
    })
    map.addLayer({
      id: L.cursor,
      type: 'circle',
      source: SOURCES.cursor,
      paint: {
        'circle-radius': 13,
        'circle-color': '#0b1220',
        'circle-stroke-width': 2.5,
        'circle-stroke-color': accent,
      },
    })
    map.addLayer({
      id: L.cursorArrow,
      type: 'symbol',
      source: SOURCES.cursor,
      layout: {
        'icon-image': ARROW_IMAGE,
        'icon-size': 0.65,
        'icon-rotate': ['get', 'course'],
        'icon-rotation-alignment': 'map',
        'icon-allow-overlap': true,
      },
      paint: { 'icon-color': accent },
    })

    return () => {
      const [first, ...rest] = Object.values(SOURCES)
      removeLayers(map, Object.values(L).reverse(), first)
      for (const source of rest) removeLayers(map, [], source)
    }
  }, [mapCtx])

  // Datos del recorrido
  const map = mapCtx?.map
  useEffect(() => {
    if (!map) return
    map.getSource<GeoJSONSource>(SOURCES.line)?.setData(data.line)
    map.getSource<GeoJSONSource>(SOURCES.segments)?.setData(data.segments)
    map.getSource<GeoJSONSource>(SOURCES.ends)?.setData(data.ends)
  }, [map, data])

  // Encuadre: solo cuando cambia el recorrido; al llegar el ajuste a las calles el mapa no se mueve
  useEffect(() => {
    if (!map) return
    const bounds = boundsOf(positions.map((p) => [p.lng, p.lat]))
    if (bounds) {
      const mobile = window.matchMedia('(max-width: 767px)').matches
      const container = map.getContainer()
      // Deja libre el espacio del panel flotante del historial
      const padding = mobile
        ? { top: 50, left: 30, right: 30, bottom: container.clientHeight * 0.58 + 20 }
        : { top: 60, bottom: 60, right: 60, left: 420 }
      map.fitBounds(bounds, { padding, maxZoom: 16, duration: 0 })
    }
    // Solo encuadra cuando cambia el recorrido, no con cada cambio de estilo
  }, [map, positions])

  // Posición de reproducción: si sale de la vista, el mapa la sigue
  useEffect(() => {
    if (!mapCtx) return
    const { map } = mapCtx
    map.getSource<GeoJSONSource>(SOURCES.cursor)?.setData(cursorData(cursor))
    if (cursor && !map.isMoving() && !map.getBounds().contains([cursor.lng, cursor.lat])) {
      map.panTo([cursor.lng, cursor.lat], { duration: 300 })
    }
  }, [mapCtx, cursor])

  return null
}
