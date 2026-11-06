import { Marker, type GeoJSONSource, type LngLat as MLLngLat, type Map as MLMap, type MapMouseEvent } from 'maplibre-gl'
import { useEffect, useRef } from 'react'
import type { GeofenceArea, GeofenceShape, LngLat } from '@/api'
import { areaGeometry, destination, distanceM } from '@/lib/geo'
import { removeLayers, useMapContext } from './context'

const SOURCE = 'geofence-draft'
const L = { fill: 'geofence-draft-fill', line: 'geofence-draft-line' }
/** Clase de los puntos arrastrables: los clics sobre ellos no agregan puntos */
const HANDLE = 'geofence-handle'
const PIN_COLOR = '#dc2626'
/** Zoom mínimo al llegar a una dirección: se ve la manzana */
const PIN_ZOOM = 17

interface Props {
  area: GeofenceArea | null
  /** Forma que se empieza a dibujar con el primer clic, mientras no hay área */
  shape: GeofenceShape
  color: string
  onChange: (area: GeofenceArea) => void
  /** Dirección elegida en el buscador: el mapa vuela hasta ahí y deja un pin (otro objeto = otra búsqueda) */
  pin?: LngLat | null
}

const toLngLat = (ll: MLLngLat): LngLat => [ll.lng, ll.lat]

/** Vértices editables: el anillo exterior de un polígono o el trazo de una ruta */
const vertices = (area: GeofenceArea): LngLat[] =>
  area.shape === 'polygon' ? area.rings[0] : area.shape === 'line' ? area.path : []

const withVertices = (area: GeofenceArea, points: LngLat[]): GeofenceArea =>
  area.shape === 'polygon' ? { ...area, rings: [points, ...area.rings.slice(1)] } : { shape: 'line', path: points }

/** Lo que se dibuja mientras la forma está incompleta (un polígono de 2 puntos se ve como línea) */
function preview(area: GeofenceArea | null): GeoJSON.FeatureCollection {
  let geometry: GeoJSON.Geometry | null = null
  if (area?.shape === 'polygon' && area.rings[0].length < 3) {
    geometry = area.rings[0].length === 2 ? { type: 'LineString', coordinates: area.rings[0] } : null
  } else if (area && !(area.shape === 'line' && area.path.length < 2)) {
    geometry = areaGeometry(area)
  }
  return { type: 'FeatureCollection', features: geometry ? [{ type: 'Feature', geometry, properties: {} }] : [] }
}

/** Radio inicial de un círculo: un octavo del ancho visible, redondeado */
function defaultRadius(map: MLMap) {
  const { width, height } = map.getCanvas().getBoundingClientRect()
  const left = toLngLat(map.unproject([0, height / 2]))
  const right = toLngLat(map.unproject([width, height / 2]))
  const r = distanceM(left, right) / 8
  const step = r > 1000 ? 100 : 10
  return Math.max(step, Math.round(r / step) * step)
}

function handleElement(kind: 'vertex' | 'mid' | 'center' | 'radius', color: string) {
  const el = document.createElement('div')
  el.className = `${HANDLE} rounded-full shadow-[0_1px_4px_rgb(0_0_0/0.6)] ${
    kind === 'mid' ? 'size-2.5 border bg-white/60' : 'size-3.5 border-2 bg-white'
  } ${kind === 'radius' ? 'cursor-ew-resize' : 'cursor-move'}`
  el.style.borderColor = color
  el.title = {
    vertex: 'Arrastrá para mover · doble clic para borrar',
    mid: 'Arrastrá para agregar un punto',
    center: 'Arrastrá para mover el círculo',
    radius: 'Arrastrá para cambiar el radio',
  }[kind]
  return el
}

/** Editor de geocercas sobre el mapa: clic para agregar puntos, puntos arrastrables */
export function GeofenceDrawLayer({ area, shape, color, onChange, pin = null }: Props) {
  const mapCtx = useMapContext()
  const latest = useRef({ area, shape, onChange })
  useEffect(() => {
    latest.current = { area, shape, onChange }
  })

  // Capas del borrador; mientras se edita, doble clic no hace zoom (borra puntos)
  useEffect(() => {
    if (!mapCtx) return
    const { map } = mapCtx
    map.addSource(SOURCE, { type: 'geojson', data: preview(latest.current.area) })
    map.addLayer({
      id: L.fill,
      type: 'fill',
      source: SOURCE,
      filter: ['==', ['geometry-type'], 'Polygon'],
      paint: { 'fill-color': color, 'fill-opacity': 0.22 },
    })
    map.addLayer({
      id: L.line,
      type: 'line',
      source: SOURCE,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': color, 'line-width': 3, 'line-dasharray': [2, 1] },
    })
    map.doubleClickZoom.disable()
    map.getCanvas().style.cursor = 'crosshair'
    return () => {
      removeLayers(map, Object.values(L).reverse(), SOURCE)
      try {
        map.doubleClickZoom.enable()
        map.getCanvas().style.cursor = ''
      } catch {
        // el mapa ya no existe
      }
    }
    // El color se actualiza aparte, sin volver a crear las capas
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapCtx])

  useEffect(() => {
    mapCtx?.map.getSource<GeoJSONSource>(SOURCE)?.setData(preview(area))
  }, [mapCtx, area])

  useEffect(() => {
    const map = mapCtx?.map
    if (!map?.getLayer(L.fill)) return
    map.setPaintProperty(L.fill, 'fill-color', color)
    map.setPaintProperty(L.line, 'line-color', color)
  }, [mapCtx, color])

  // Pin de la dirección buscada: el mapa se centra ahí y el pin se quita al elegir otra o al cerrar el editor
  useEffect(() => {
    const map = mapCtx?.map
    if (!map || !pin) return
    const marker = new Marker({ color: PIN_COLOR }).setLngLat(pin).addTo(map)
    // Con la clase de los puntos arrastrables, un clic sobre el pin no agrega vértices ni mueve el círculo
    marker.getElement().classList.add(HANDLE)
    marker.getElement().dataset.testid = 'address-pin'
    // En escritorio el panel lateral flotante tapa ~360 px a la izquierda: se corre el centro hacia la parte libre
    const mobile = window.matchMedia('(max-width: 767px)').matches
    map.flyTo({ center: pin, zoom: Math.max(map.getZoom(), PIN_ZOOM), offset: mobile ? [0, 0] : [200, 0], duration: 800 })
    return () => {
      marker.remove()
    }
  }, [mapCtx, pin])

  // Clic en el mapa: agrega un punto o, en un círculo, ubica el centro
  useEffect(() => {
    const map = mapCtx?.map
    if (!map) return
    const click = (e: MapMouseEvent) => {
      if ((e.originalEvent.target as HTMLElement | null)?.closest(`.${HANDLE}`)) return
      const p: LngLat = [e.lngLat.lng, e.lngLat.lat]
      const { area, shape, onChange } = latest.current
      if (shape === 'circle') {
        if (!area) onChange({ shape: 'circle', center: p, radiusM: defaultRadius(map) })
        return
      }
      if (!area) onChange(shape === 'polygon' ? { shape: 'polygon', rings: [[p]] } : { shape: 'line', path: [p] })
      else {
        // Doble clic para "terminar" agregaría dos puntos en el mismo lugar: se ignora el repetido
        const last = vertices(area).at(-1)
        if (last && map.project(last).dist(e.point) < 6) return
        onChange(withVertices(area, [...vertices(area), p]))
      }
    }
    map.on('click', click)
    return () => {
      map.off('click', click)
    }
  }, [mapCtx])

  // Puntos arrastrables. Durante el arrastre solo se redibuja el borrador; el cambio se confirma al soltar.
  useEffect(() => {
    const map = mapCtx?.map
    if (!map || !area) return
    const markers: Marker[] = []
    const handle = (at: LngLat, kind: Parameters<typeof handleElement>[0]) => {
      const m = new Marker({ element: handleElement(kind, color), draggable: true }).setLngLat(at).addTo(map)
      markers.push(m)
      return m
    }
    const draw = (next: GeofenceArea) => map.getSource<GeoJSONSource>(SOURCE)?.setData(preview(next))
    const commit = (next: GeofenceArea) => latest.current.onChange(next)

    if (area.shape === 'circle') {
      let next: GeofenceArea = area
      const center = handle(area.center, 'center')
      const radius = handle(destination(area.center, area.radiusM, 90), 'radius')
      center.on('drag', () => {
        const c = toLngLat(center.getLngLat())
        next = { ...area, center: c }
        radius.setLngLat(destination(c, area.radiusM, 90))
        draw(next)
      })
      radius.on('drag', () => {
        next = { ...area, radiusM: Math.max(1, Math.round(distanceM(area.center, toLngLat(radius.getLngLat())))) }
        draw(next)
      })
      center.on('dragend', () => commit(next))
      radius.on('dragend', () => commit(next))
    } else {
      const points = vertices(area)
      const closed = area.shape === 'polygon'
      const min = closed ? 3 : 2

      points.forEach((p, i) => {
        let next: GeofenceArea = area
        const m = handle(p, 'vertex')
        m.on('drag', () => {
          const copy = [...points]
          copy[i] = toLngLat(m.getLngLat())
          next = withVertices(area, copy)
          draw(next)
        })
        m.on('dragend', () => commit(next))
        m.getElement().addEventListener('dblclick', (e) => {
          e.stopPropagation()
          if (points.length > min)
            commit(
              withVertices(
                area,
                points.filter((_, j) => j !== i),
              ),
            )
        })
      })

      // Un punto intermedio por tramo; al arrastrarlo se convierte en vértice
      const segments = closed ? (points.length >= 3 ? points.length : 0) : points.length - 1
      for (let i = 0; i < segments; i++) {
        const [a, b] = [points[i], points[(i + 1) % points.length]]
        let next: GeofenceArea = area
        const m = handle([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], 'mid')
        m.on('drag', () => {
          next = withVertices(area, [...points.slice(0, i + 1), toLngLat(m.getLngLat()), ...points.slice(i + 1)])
          draw(next)
        })
        m.on('dragend', () => commit(next))
      }
    }

    return () => markers.forEach((m) => m.remove())
  }, [mapCtx, area, color])

  return null
}
