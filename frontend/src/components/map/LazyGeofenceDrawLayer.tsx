import { lazy, Suspense, useState, type ComponentProps } from 'react'
import { createLoader } from './loader'

// Usa Marker de maplibre-gl: se carga junto al mapa, nunca con el resto de la app
const drawLayer = createLoader(() => import('./GeofenceDrawLayer'))

type Props = ComponentProps<typeof import('./GeofenceDrawLayer').GeofenceDrawLayer>

/** Se crea el lazy por montaje: tras un fallo, "Recargar mapa" remonta esto y pide el chunk otra vez */
export function LazyGeofenceDrawLayer(props: Props) {
  const [Layer] = useState(() => lazy(() => drawLayer.load().then((m) => ({ default: m.GeofenceDrawLayer }))))
  return (
    <Suspense fallback={null}>
      <Layer {...props} />
    </Suspense>
  )
}
