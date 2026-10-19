import type { Map as MLMap } from 'maplibre-gl'

/** El contenedor del mapa, con la instancia colgada solo en las compilaciones de e2e */
export interface MapHost extends HTMLElement {
  __map?: MLMap
}

/** Para inspeccionar el mapa desde los e2e (posición proyectada de las unidades); no existe en producción */
export function exposeMapForE2E(map: MLMap) {
  if (import.meta.env.VITE_E2E) (map.getContainer() as MapHost).__map = map
}
