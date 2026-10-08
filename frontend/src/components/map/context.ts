import type { Map as MLMap } from 'maplibre-gl'
import { createContext, useContext } from 'react'

export interface MapContextValue {
  map: MLMap
  /** Cambia cada vez que se carga un estilo; las capas se vuelven a agregar cuando cambia */
  styleVersion: number
  /** false mientras se carga otro estilo: en ese momento no se pueden agregar capas */
  ready: boolean
}

export const MapContext = createContext<MapContextValue | null>(null)

/** Para componentes hijos de <MapCanvas>. Devuelve null mientras el estilo del mapa no está listo. */
export const useMapContext = () => {
  const ctx = useContext(MapContext)
  return ctx?.ready ? ctx : null
}

/** Quita capas y fuente sin fallar si el mapa ya fue destruido */
export function removeLayers(map: MLMap, layerIds: string[], sourceId: string) {
  try {
    for (const id of layerIds) if (map.getLayer(id)) map.removeLayer(id)
    if (map.getSource(sourceId)) map.removeSource(sourceId)
  } catch {
    // el mapa ya no existe
  }
}
