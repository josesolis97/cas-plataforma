import { LngLatBounds } from 'maplibre-gl'
import { useEffect, useRef } from 'react'
import { useMapContext } from '@/components/map/context'
import type { UnitFeature } from '@/components/map/UnitsLayer'
import { overlayInsets, sameInsets } from './layout'

interface Props {
  features: UnitFeature[]
  selected: UnitFeature | null
  /** Hay panel de unidad abierto (aunque la unidad no tenga posición o esté filtrada) */
  hasPanel: boolean
  follow: boolean
}

const insets = (container: HTMLElement, withPanel: boolean) =>
  overlayInsets(window.innerWidth, container.clientHeight, withPanel)

/** Encuadra la flota al inicio, vuela a la unidad elegida y la sigue si "follow" está activo */
export function CameraController({ features, selected, hasPanel, follow }: Props) {
  const mapCtx = useMapContext()
  const fitted = useRef(false)
  const lastSelectedId = useRef<number | null>(null)
  const hasPanelRef = useRef(hasPanel)
  useEffect(() => {
    hasPanelRef.current = hasPanel
  })

  // Al girar o redimensionar cambia qué paneles tapan el mapa: se reaplica el encuadre sin mover el centro
  useEffect(() => {
    if (!mapCtx) return
    const { map } = mapCtx
    let waiting = false
    const onMoveEnd = () => {
      waiting = false
      onResize()
    }
    const onResize = () => {
      // Un vuelo o seguimiento en curso no se aborta (p. ej. teclado del teléfono): se reaplica al terminar
      if (map.isMoving()) {
        if (!waiting) {
          waiting = true
          map.once('moveend', onMoveEnd)
        }
        return
      }
      const cur = map.getPadding()
      const next = insets(map.getContainer(), hasPanelRef.current)
      if (!sameInsets(cur, next)) map.easeTo({ padding: next, duration: 0 })
    }
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
      map.off('moveend', onMoveEnd)
    }
  }, [mapCtx])

  useEffect(() => {
    if (!mapCtx || fitted.current || selected || features.length === 0) return
    fitted.current = true
    if (features.length === 1) {
      mapCtx.map.jumpTo({
        center: [features[0].lng, features[0].lat],
        zoom: 14,
        padding: insets(mapCtx.map.getContainer(), false),
      })
      return
    }
    const bounds = new LngLatBounds()
    for (const f of features) bounds.extend([f.lng, f.lat])
    const pad = insets(mapCtx.map.getContainer(), false)
    mapCtx.map.fitBounds(bounds, {
      padding: { top: 60 + pad.top, bottom: 60 + pad.bottom, left: 60 + pad.left, right: 60 + pad.right },
      maxZoom: 15,
      duration: 0,
    })
  }, [mapCtx, features, selected])

  useEffect(() => {
    if (!mapCtx || !selected) {
      if (lastSelectedId.current !== null && mapCtx) {
        mapCtx.map.easeTo({ padding: insets(mapCtx.map.getContainer(), hasPanel) })
      }
      lastSelectedId.current = null
      return
    }
    const { map } = mapCtx
    const center: [number, number] = [selected.lng, selected.lat]
    if (lastSelectedId.current !== selected.id) {
      lastSelectedId.current = selected.id
      fitted.current = true
      map.flyTo({ center, zoom: Math.max(map.getZoom(), 15), padding: insets(map.getContainer(), true), duration: 900 })
    } else if (follow) {
      map.easeTo({ center, padding: insets(map.getContainer(), true), duration: 600 })
    }
  }, [mapCtx, selected, hasPanel, follow])

  return null
}
