import { LngLatBounds } from 'maplibre-gl'
import { useEffect, useRef } from 'react'
import { useMapContext } from '@/components/map/context'
import type { UnitFeature } from '@/components/map/UnitsLayer'

interface Props {
  features: UnitFeature[]
  selected: UnitFeature | null
  follow: boolean
}

const DESKTOP_SIDEBAR = 360
const DESKTOP_PANEL = 420

const isMobile = () => window.matchMedia('(max-width: 767px)').matches

/** Espacio que ocupan los paneles flotantes sobre el mapa */
function overlayPadding(container: HTMLElement, withPanel: boolean) {
  if (isMobile()) {
    return { top: 0, left: 0, right: 0, bottom: withPanel ? container.clientHeight * 0.55 : 0 }
  }
  return { top: 0, bottom: 0, left: DESKTOP_SIDEBAR, right: withPanel ? DESKTOP_PANEL : 0 }
}

/** Encuadra la flota al inicio, vuela a la unidad elegida y la sigue si "follow" está activo */
export function CameraController({ features, selected, follow }: Props) {
  const mapCtx = useMapContext()
  const fitted = useRef(false)
  const lastSelectedId = useRef<number | null>(null)

  useEffect(() => {
    if (!mapCtx || fitted.current || selected || features.length === 0) return
    fitted.current = true
    if (features.length === 1) {
      mapCtx.map.jumpTo({
        center: [features[0].lng, features[0].lat],
        zoom: 14,
        padding: overlayPadding(mapCtx.map.getContainer(), false),
      })
      return
    }
    const bounds = new LngLatBounds()
    for (const f of features) bounds.extend([f.lng, f.lat])
    const pad = overlayPadding(mapCtx.map.getContainer(), false)
    mapCtx.map.fitBounds(bounds, {
      padding: { top: 60 + pad.top, bottom: 60 + pad.bottom, left: 60 + pad.left, right: 60 + pad.right },
      maxZoom: 15,
      duration: 0,
    })
  }, [mapCtx, features, selected])

  useEffect(() => {
    if (!mapCtx || !selected) {
      if (lastSelectedId.current !== null && mapCtx) {
        mapCtx.map.easeTo({ padding: overlayPadding(mapCtx.map.getContainer(), false) })
      }
      lastSelectedId.current = null
      return
    }
    const { map } = mapCtx
    const center: [number, number] = [selected.lng, selected.lat]
    if (lastSelectedId.current !== selected.id) {
      lastSelectedId.current = selected.id
      fitted.current = true
      map.flyTo({ center, zoom: Math.max(map.getZoom(), 15), padding: overlayPadding(map.getContainer(), true), duration: 900 })
    } else if (follow) {
      map.easeTo({ center, padding: overlayPadding(map.getContainer(), true), duration: 600 })
    }
  }, [mapCtx, selected, follow])

  return null
}
