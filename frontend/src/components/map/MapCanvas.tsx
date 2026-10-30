import { lazy, Suspense, useState } from 'react'
import { cn } from '@/lib/utils'
import type { MapCanvasProps } from './MapCanvasImpl'
import { MapErrorBoundary } from './MapErrorBoundary'
import { mapChunk } from './mapChunk'

/** Misma caja y fondo que el mapa real, para que al llegar el chunk no se mueva nada */
function MapFallback({ className }: { className?: string }) {
  return <div className={cn('relative h-full w-full bg-bg', className)} />
}

/** React.lazy guarda para siempre un fallo de carga; al crearlo acá, "Recargar mapa" (que desmonta y remonta esto) pide el chunk de nuevo */
function LazyMap(props: MapCanvasProps) {
  const [LoadedMap] = useState(() => lazy(mapChunk.load))
  return (
    <Suspense fallback={<MapFallback className={props.className} />}>
      <LoadedMap {...props} />
    </Suspense>
  )
}

export function MapCanvas(props: MapCanvasProps) {
  return (
    <MapErrorBoundary>
      <LazyMap {...props} />
    </MapErrorBoundary>
  )
}
