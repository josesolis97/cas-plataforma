import { Check, ChevronUp, Layers } from 'lucide-react'
import { Map as MLMap, NavigationControl, ScaleControl, type StyleSpecification } from 'maplibre-gl'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { shouldCloseMenu } from '@/lib/popover'
import { useServerInfo } from '@/features/auth/hooks'
import { cn } from '@/lib/utils'
import { MapContext, type MapContextValue } from './context'
import { MapErrorBoundary } from './MapErrorBoundary'
import { addMapImages } from './images'
import { exposeMapForE2E } from './testHook'
import './worker'
import { buildMapStyles, GLYPHS, initialStyleId, type MapStyleDef, type MapStyleGroup } from './styles'

const STYLE_KEY = 'map-style-v3'

/** Estilo vacío mientras se resuelve el real (algunos proveedores piden una sesión antes) */
const PLACEHOLDER: StyleSpecification = {
  version: 8,
  glyphs: GLYPHS,
  sources: {},
  layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#05070b' } }],
}

const readStored = () => {
  try {
    return localStorage.getItem(STYLE_KEY)
  } catch {
    return null
  }
}

interface Props {
  center: { lat: number; lng: number }
  zoom: number
  className?: string
  children?: ReactNode
  /** Botones extra en la barra inferior izquierda, junto al selector de mapa */
  controls?: ReactNode
  /** Clases para ubicar esa barra (por ejemplo, correrla a la derecha de un panel flotante) */
  controlsClassName?: string
}

export function MapCanvas(props: Props) {
  return (
    <MapErrorBoundary>
      <MapCanvasInner {...props} />
    </MapErrorBoundary>
  )
}

function MapCanvasInner({ center, zoom, className, children, controls, controlsClassName }: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MLMap | null>(null)
  const requestRef = useRef(0)
  /** Se incrementa con cada setStyle; sirve para ignorar avisos de un estilo ya reemplazado */
  const styleTokenRef = useRef(0)
  const [ctx, setCtx] = useState<MapContextValue | null>(null)
  const [error, setError] = useState<string | null>(null)

  const server = useServerInfo().data
  const styles = useMemo(() => buildMapStyles(server), [server])
  const [styleId, setStyleId] = useState(() => initialStyleId(styles, readStored(), server?.defaultMap ?? null))

  /** Cambia el estilo; hasta el próximo style.load las capas no se pueden tocar */
  const setStyle = (style: string | StyleSpecification) => {
    const map = mapRef.current
    if (!map) return
    styleTokenRef.current++
    setCtx((prev) => (prev ? { ...prev, ready: false } : prev))
    map.setStyle(style, { diff: false })
  }

  /** Resuelve y aplica un estilo; si falla, vuelve a "Oscuro" y lo avisa */
  const applyStyle = async (def: MapStyleDef) => {
    const request = ++requestRef.current
    setError(null)
    try {
      const style = await def.load()
      if (request !== requestRef.current) return // el usuario eligió otro mientras cargaba
      setStyle(style)
    } catch (e) {
      if (request !== requestRef.current) return
      console.error(e)
      setError(`No se pudo cargar "${def.label}".`)
      const fallback = styles.find((s) => s.id === 'dark')
      if (fallback && fallback.id !== def.id) {
        setStyleId(fallback.id)
        setStyle(await fallback.load())
      }
    }
  }

  useEffect(() => {
    const map = new MLMap({
      container: containerRef.current!,
      style: PLACEHOLDER,
      center: [center.lng, center.lat],
      zoom,
      attributionControl: { compact: true },
    })
    mapRef.current = map
    exposeMapForE2E(map)
    map.addControl(new NavigationControl({ visualizePitch: true }), 'bottom-right')
    map.addControl(new ScaleControl({ unit: 'metric' }), 'bottom-right')
    let disposed = false
    map.on('style.load', async () => {
      const token = styleTokenRef.current
      await addMapImages(map)
      // El mapa pudo destruirse mientras cargaban los íconos (desmontaje, StrictMode)
      if (disposed) return
      // Si mientras tanto se pidió otro estilo, su propio style.load avisará cuando esté listo
      if (token !== styleTokenRef.current) return
      setCtx((prev) => ({ map, styleVersion: (prev?.styleVersion ?? 0) + 1, ready: true }))
    })
    const initial = styles.find((s) => s.id === styleId) ?? styles[0]
    void applyStyle(initial)
    return () => {
      disposed = true
      mapRef.current = null
      setCtx(null)
      map.remove()
    }
    // El mapa se crea una sola vez; centro, zoom y estilo solo son iniciales
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const changeStyle = (def: MapStyleDef) => {
    setStyleId(def.id)
    try {
      localStorage.setItem(STYLE_KEY, def.id)
    } catch {
      // sin persistencia
    }
    void applyStyle(def)
  }

  return (
    <div className={cn('relative h-full w-full bg-bg', className)}>
      {/* Alto explícito: el CSS de MapLibre fuerza position: relative en este div */}
      <div ref={containerRef} className="h-full w-full" />
      <div className={cn('absolute bottom-8 left-3 z-10 flex items-center gap-2', controlsClassName)}>
        {controls}
        <StylePicker styles={styles} value={styleId} onChange={changeStyle} />
      </div>
      {error && (
        <div className="glass absolute bottom-20 left-1/2 z-10 -translate-x-1/2 rounded-lg px-3 py-2 text-xs text-red-300">
          {error}
        </div>
      )}
      {ctx && <MapContext.Provider value={ctx}>{children}</MapContext.Provider>}
    </div>
  )
}

const GROUP_ORDER: MapStyleGroup[] = ['Base', 'Satélite', 'Google', 'Otros']

function StylePicker({
  styles,
  value,
  onChange,
}: {
  styles: MapStyleDef[]
  value: string
  onChange: (def: MapStyleDef) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const current = styles.find((s) => s.id === value)

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (!shouldCloseMenu(e, ref.current, !!document.querySelector('[role="dialog"]'))) return
      // Esc consumido: las capas de más afuera (el cajón de la lista) no deben cerrarse también
      if (e.type === 'keydown') e.preventDefault()
      setOpen(false)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        className={cn(
          'glass flex h-[38px] items-center gap-2 rounded-xl px-3 text-xs font-medium transition-colors',
          open ? 'text-brand' : 'text-fg hover:text-brand',
        )}
        title="Tipo de mapa"
      >
        <Layers className="size-4" />
        <span className="max-sm:hidden">{current?.label ?? 'Mapa'}</span>
        <ChevronUp className={cn('size-3.5 text-faint transition-transform', !open && 'rotate-180')} />
      </button>

      {open && (
        <div className="glass absolute bottom-12 left-0 z-30 max-h-[60vh] w-56 animate-fade-in overflow-y-auto rounded-xl p-1.5">
          {GROUP_ORDER.map((group) => {
            const items = styles.filter((s) => s.group === group)
            if (items.length === 0) return null
            return (
              <div key={group} className="py-1">
                <div className="eyebrow px-2.5 pb-1 pt-1.5">{group}</div>
                {items.map((s) => (
                  <button
                    key={s.id}
                    onClick={() => {
                      onChange(s)
                      setOpen(false)
                    }}
                    className={cn(
                      'flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors',
                      s.id === value ? 'bg-brand/10 text-brand' : 'text-fg hover:bg-hover',
                    )}
                  >
                    {s.label}
                    {s.id === value && <Check className="size-4" />}
                  </button>
                ))}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
