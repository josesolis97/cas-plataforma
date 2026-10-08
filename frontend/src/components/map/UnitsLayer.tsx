import type { ExpressionSpecification, GeoJSONSource, MapLayerMouseEvent } from 'maplibre-gl'
import { useEffect, useRef } from 'react'
import { categoryImage, type Category } from '@/lib/categories'
import { DIRECTION_IMAGE } from './images'
import { removeLayers, useMapContext } from './context'
import { accentColor, FONT_BOLD } from './styles'

export interface UnitFeature {
  id: number
  name: string
  lat: number
  lng: number
  course: number
  color: string
  moving: boolean
  category: Category
}

const SOURCE = 'units'
const L = {
  clusterHalo: 'units-cluster-halo',
  clusters: 'units-clusters',
  clusterCount: 'units-cluster-count',
  glow: 'units-glow',
  selected: 'units-selected',
  direction: 'units-direction',
  point: 'units-point',
  icon: 'units-icon',
  label: 'units-label',
}

const toGeoJSON = (units: UnitFeature[]): GeoJSON.FeatureCollection => ({
  type: 'FeatureCollection',
  features: units.map((u) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [u.lng, u.lat] },
    properties: {
      id: u.id,
      name: u.name,
      course: u.course,
      color: u.color,
      moving: u.moving,
      icon: categoryImage(u.category),
    },
  })),
})

const selectedFilter = (id: number | null): ExpressionSpecification => ['==', ['get', 'id'], id ?? -1]

interface Props {
  units: UnitFeature[]
  selectedId: number | null
  onSelect: (id: number) => void
}

export function UnitsLayer({ units, selectedId, onSelect }: Props) {
  const mapCtx = useMapContext()
  // Valores actuales para cuando hay que volver a crear las capas (cambio de estilo) o en handlers
  const latest = useRef({ units, selectedId, onSelect })
  useEffect(() => {
    latest.current = { units, selectedId, onSelect }
  })

  // Crea fuente y capas (de nuevo cada vez que cambia el estilo del mapa)
  useEffect(() => {
    if (!mapCtx) return
    const { map } = mapCtx
    const ACCENT = accentColor()

    map.addSource(SOURCE, {
      type: 'geojson',
      data: toGeoJSON(latest.current.units),
      cluster: true,
      clusterMaxZoom: 13,
      clusterRadius: 45,
    })

    map.addLayer({
      id: L.clusterHalo,
      type: 'circle',
      source: SOURCE,
      filter: ['has', 'point_count'],
      paint: {
        'circle-color': ACCENT,
        'circle-opacity': 0.25,
        'circle-blur': 0.8,
        'circle-radius': ['step', ['get', 'point_count'], 28, 10, 34, 50, 42],
      },
    })
    map.addLayer({
      id: L.clusters,
      type: 'circle',
      source: SOURCE,
      filter: ['has', 'point_count'],
      paint: {
        'circle-color': '#0b1220',
        'circle-opacity': 0.92,
        'circle-radius': ['step', ['get', 'point_count'], 17, 10, 21, 50, 27],
        'circle-stroke-width': 1.5,
        'circle-stroke-color': ACCENT,
      },
    })
    map.addLayer({
      id: L.clusterCount,
      type: 'symbol',
      source: SOURCE,
      filter: ['has', 'point_count'],
      layout: { 'text-field': ['get', 'point_count_abbreviated'], 'text-font': FONT_BOLD, 'text-size': 13 },
      paint: { 'text-color': '#e6edf6' },
    })
    // Resplandor del color del estado debajo de cada unidad
    map.addLayer({
      id: L.glow,
      type: 'circle',
      source: SOURCE,
      filter: ['!', ['has', 'point_count']],
      paint: {
        'circle-radius': 24,
        'circle-color': ['get', 'color'],
        'circle-blur': 1,
        'circle-opacity': ['case', ['==', ['get', 'moving'], true], 0.55, 0.3],
      },
    })
    map.addLayer({
      id: L.selected,
      type: 'circle',
      source: SOURCE,
      filter: ['all', ['!', ['has', 'point_count']], selectedFilter(latest.current.selectedId)],
      paint: {
        'circle-radius': 24,
        'circle-color': ACCENT,
        'circle-opacity': 0.12,
        'circle-stroke-width': 2,
        'circle-stroke-color': ACCENT,
      },
    })
    map.addLayer({
      id: L.direction,
      type: 'symbol',
      source: SOURCE,
      filter: ['all', ['!', ['has', 'point_count']], ['==', ['get', 'moving'], true]],
      layout: {
        'icon-image': DIRECTION_IMAGE,
        'icon-rotate': ['get', 'course'],
        'icon-rotation-alignment': 'map',
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
      paint: { 'icon-color': ['get', 'color'], 'icon-halo-color': '#05070b', 'icon-halo-width': 1.5 },
    })
    map.addLayer({
      id: L.point,
      type: 'circle',
      source: SOURCE,
      filter: ['!', ['has', 'point_count']],
      paint: {
        'circle-radius': 14,
        'circle-color': ['get', 'color'],
        'circle-stroke-width': 2,
        'circle-stroke-color': '#05070b',
      },
    })
    map.addLayer({
      id: L.icon,
      type: 'symbol',
      source: SOURCE,
      filter: ['!', ['has', 'point_count']],
      layout: {
        'icon-image': ['get', 'icon'],
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
    })
    map.addLayer({
      id: L.label,
      type: 'symbol',
      source: SOURCE,
      filter: ['!', ['has', 'point_count']],
      minzoom: 9,
      layout: {
        'text-field': ['get', 'name'],
        'text-font': FONT_BOLD,
        'text-size': 11.5,
        'text-letter-spacing': 0.02,
        'text-offset': [0, 1.9],
        'text-anchor': 'top',
        'text-optional': true,
      },
      paint: { 'text-color': '#e6edf6', 'text-halo-color': '#05070b', 'text-halo-width': 1.8 },
    })

    const clickPoint = (e: MapLayerMouseEvent) => {
      const id = e.features?.[0]?.properties?.id
      if (typeof id === 'number') latest.current.onSelect(id)
    }
    const clickCluster = async (e: MapLayerMouseEvent) => {
      const feature = e.features?.[0]
      if (!feature || feature.geometry.type !== 'Point') return
      const zoom = await map.getSource<GeoJSONSource>(SOURCE)!.getClusterExpansionZoom(feature.properties.cluster_id)
      map.easeTo({ center: feature.geometry.coordinates as [number, number], zoom: zoom + 0.5 })
    }
    const pointer = () => (map.getCanvas().style.cursor = 'pointer')
    const unpointer = () => (map.getCanvas().style.cursor = '')

    map.on('click', L.point, clickPoint)
    map.on('click', L.clusters, clickCluster)
    for (const layer of [L.point, L.clusters]) {
      map.on('mouseenter', layer, pointer)
      map.on('mouseleave', layer, unpointer)
    }

    return () => {
      map.off('click', L.point, clickPoint)
      map.off('click', L.clusters, clickCluster)
      for (const layer of [L.point, L.clusters]) {
        map.off('mouseenter', layer, pointer)
        map.off('mouseleave', layer, unpointer)
      }
      removeLayers(map, Object.values(L).reverse(), SOURCE)
    }
  }, [mapCtx])

  useEffect(() => {
    mapCtx?.map.getSource<GeoJSONSource>(SOURCE)?.setData(toGeoJSON(units))
  }, [mapCtx, units])

  useEffect(() => {
    const map = mapCtx?.map
    // Si se está cargando otro estilo la capa todavía no existe; al terminar se crea con la selección actual
    if (!map?.getLayer(L.selected)) return
    map.setFilter(L.selected, ['all', ['!', ['has', 'point_count']], selectedFilter(selectedId)])
  }, [mapCtx, selectedId])

  // Anillo pulsante alrededor de la unidad seleccionada
  useEffect(() => {
    const map = mapCtx?.map
    if (!map || selectedId === null) return
    let frame = 0
    const tick = (t: number) => {
      if (map.getLayer(L.selected)) {
        const p = (t % 1600) / 1600
        map.setPaintProperty(L.selected, 'circle-radius', 18 + p * 16)
        map.setPaintProperty(L.selected, 'circle-stroke-opacity', 1 - p)
        map.setPaintProperty(L.selected, 'circle-opacity', 0.18 * (1 - p))
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [mapCtx, selectedId])

  return null
}
