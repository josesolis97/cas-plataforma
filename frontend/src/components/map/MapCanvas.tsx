import { lazy, Suspense } from 'react'
import { cn } from '@/lib/utils'
import type { MapCanvasProps } from './MapCanvasImpl'
import { MapErrorBoundary } from './MapErrorBoundary'
import { mapChunk } from './mapChunk'

const LazyMapCanvas = lazy(mapChunk.load)

/** Misma caja y fondo que el mapa real, para que al llegar el chunk no se mueva nada */
function MapFallback({ className }: { className?: string }) {
  return <div className={cn('relative h-full w-full bg-bg', className)} />
}

export function MapCanvas(props: MapCanvasProps) {
  return (
    <MapErrorBoundary>
      <Suspense fallback={<MapFallback className={props.className} />}>
        <LazyMapCanvas {...props} />
      </Suspense>
    </MapErrorBoundary>
  )
}
