import type { GeoJSONSource, SymbolLayerSpecification } from 'maplibre-gl'
import { useEffect, useMemo, useRef } from 'react'
import type { Geofence } from '@/api'
import { removeLayers, useMapContext } from './context'
import { GEOFENCE_DEFAULT_COLOR, geofenceBounds } from './geofences'
import { FONT_BOLD } from './styles'

const SOURCE = 'geofences'
const L = {
  fill: 'geofences-fill',
  line: 'geofences-line',
  label: 'geofences-label',
  lineLabel: 'geofences-line-label',
}

const toGeoJSON = (items: Geofence[]): GeoJSON.FeatureCollection => ({
  type: 'FeatureCollection',
  features: items.map((g) => ({
    type: 'Feature',
    id: g.id,
    geometry: g.geometry,
    properties: { id: g.id, name: g.name, color: g.color ?? GEOFENCE_DEFAULT_COLOR },
  })),
})


interface Props {
  geofences: Geofence[]
  visible: boolean
  /** Geocerca a encuadrar; cambia cuando el usuario la elige en la lista */
  focus: { geofence: Geofence; nonce: number } | null
  /** Geocerca que no se dibuja (la que se está editando) */
  hiddenId?: number | null
}

/** Dibuja las geocercas debajo de las unidades. Hay que montarla antes que <UnitsLayer>. */
export function GeofencesLayer({ geofences, visible, focus, hiddenId = null }: Props) {
  const mapCtx = useMapContext()
  const data = useMemo(() => toGeoJSON(geofences.filter((g) => g.id !== hiddenId)), [geofences, hiddenId])
  const latest = useRef({ data, visible })
  useEffect(() => {
    latest.current = { data, visible }
  })

  useEffect(() => {
    if (!mapCtx) return
    const { map } = mapCtx
    const visibility = latest.current.visible ? 'visible' : 'none'

    map.addSource(SOURCE, { type: 'geojson', data: latest.current.data })
    map.addLayer({
      id: L.fill,
      type: 'fill',
      source: SOURCE,
      filter: ['==', ['geometry-type'], 'Polygon'],
      layout: { visibility },
      paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.14 },
    })
    map.addLayer({
      id: L.line,
      type: 'line',
      source: SOURCE,
      layout: { visibility, 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': ['get', 'color'],
        'line-width': ['case', ['==', ['geometry-type'], 'LineString'], 4, 2],
        'line-opacity': 0.9,
      },
    })
    const labelLayout: SymbolLayerSpecification['layout'] = {
      visibility,
      'text-field': ['get', 'name'],
      'text-font': FONT_BOLD,
      'text-size': 12,
      'text-optional': true,
    }
    const labelPaint: SymbolLayerSpecification['paint'] = {
      'text-color': ['get', 'color'],
      'text-halo-color': '#05070b',
      'text-halo-width': 1.8,
    }
    map.addLayer({
      id: L.label,
      type: 'symbol',
      source: SOURCE,
      minzoom: 11,
      filter: ['==', ['geometry-type'], 'Polygon'],
      layout: labelLayout,
      paint: labelPaint,
    })
    map.addLayer({
      id: L.lineLabel,
      type: 'symbol',
      source: SOURCE,
      minzoom: 11,
      filter: ['==', ['geometry-type'], 'LineString'],
      layout: { ...labelLayout, 'symbol-placement': 'line' },
      paint: labelPaint,
    })

    return () => removeLayers(map, Object.values(L).reverse(), SOURCE)
  }, [mapCtx])

  useEffect(() => {
    mapCtx?.map.getSource<GeoJSONSource>(SOURCE)?.setData(data)
  }, [mapCtx, data])

  useEffect(() => {
    const map = mapCtx?.map
    if (!map) return
    for (const id of Object.values(L)) {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none')
    }
  }, [mapCtx, visible])

  // Encuadrar la geocerca elegida (nonce permite repetir la misma)
  const map = mapCtx?.map
  useEffect(() => {
    if (!map || !focus) return
    const bounds = geofenceBounds(focus.geofence)
    if (!bounds) return
    // En escritorio el panel lateral flotante tapa ~360 px a la izquierda
    const mobile = window.matchMedia('(max-width: 767px)').matches
    const padding = mobile ? 60 : { top: 80, bottom: 80, right: 80, left: 440 }
    map.fitBounds(bounds, { padding, maxZoom: 17, duration: 800 })
  }, [map, focus])

  return null
}
