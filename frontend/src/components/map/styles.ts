import type { StyleSpecification } from 'maplibre-gl'
import { GOOGLE_MAPS_KEY, MAPTILER_KEY, THIRD_PARTY_TILES } from '@/config'
import type { ServerInfo } from '@/api'

export const GLYPHS = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf'
export const FONT_REGULAR = ['Noto Sans Regular']
export const FONT_BOLD = ['Noto Sans Bold']

export type MapStyleGroup = 'Base' | 'Satélite' | 'Google' | 'Otros'

export interface MapStyleDef {
  id: string
  label: string
  group: MapStyleGroup
  /** Devuelve el estilo listo para MapLibre (algunos proveedores necesitan pedir una sesión antes) */
  load: () => Promise<string | StyleSpecification>
}

/** Estilo de una sola capa raster a partir de URLs de teselas {x}/{y}/{z} */
function rasterStyle(tiles: string[], attribution: string, maxzoom = 20): StyleSpecification {
  return {
    version: 8,
    glyphs: GLYPHS,
    sources: { raster: { type: 'raster', tiles, tileSize: 256, maxzoom, attribution } },
    layers: [{ id: 'raster', type: 'raster', source: 'raster' }],
  }
}

/** Mapa personalizado de Traccar: admite {s} (subdominios a, b, c) como Leaflet */
function customTiles(url: string) {
  return url.includes('{s}') ? ['a', 'b', 'c'].map((s) => url.replace('{s}', s)) : [url]
}

// --- Google ---------------------------------------------------------------------------

type GoogleKind = 'road' | 'satellite' | 'hybrid' | 'traffic'

/** Teselas sin clave (no oficiales). Las condiciones de Google no permiten su uso comercial. */
const GOOGLE_UNOFFICIAL_LAYER: Record<GoogleKind, string> = {
  road: 'm',
  satellite: 's',
  hybrid: 'y',
  traffic: 'm,traffic',
}

const googleUnofficial = (kind: GoogleKind) =>
  [0, 1, 2, 3].map((i) => `https://mt${i}.google.com/vt/lyrs=${GOOGLE_UNOFFICIAL_LAYER[kind]}&hl=es&x={x}&y={y}&z={z}&s=Ga`)

/** Map Tiles API oficial: cada tipo de mapa necesita una sesión (válida ~2 semanas) */
const GOOGLE_SESSION_BODY: Record<GoogleKind, object> = {
  road: { mapType: 'roadmap' },
  satellite: { mapType: 'satellite' },
  hybrid: { mapType: 'satellite', layerTypes: ['layerRoadmap'] },
  traffic: { mapType: 'roadmap', layerTypes: ['layerTraffic'] },
}

const googleSessions = new Map<string, Promise<{ session: string; expiry: number }>>()

async function googleSession(kind: GoogleKind, key: string) {
  const cacheKey = `${kind}:${key}`
  const cached = googleSessions.get(cacheKey)
  if (cached) {
    const s = await cached
    if (s.expiry * 1000 > Date.now() + 60_000) return s.session
  }
  const request = fetch(`https://tile.googleapis.com/v1/createSession?key=${encodeURIComponent(key)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...GOOGLE_SESSION_BODY[kind], language: 'es-419', region: 'AR' }),
  }).then(async (res) => {
    if (!res.ok) throw new Error(`Google Map Tiles: no se pudo crear la sesión (${res.status})`)
    const data = (await res.json()) as { session: string; expiry: string }
    return { session: data.session, expiry: Number(data.expiry) }
  })
  googleSessions.set(cacheKey, request)
  try {
    return (await request).session
  } catch (e) {
    googleSessions.delete(cacheKey)
    throw e
  }
}

function googleStyle(kind: GoogleKind, key: string | null): MapStyleDef['load'] {
  if (!key) return async () => rasterStyle(googleUnofficial(kind), '© Google')
  return async () => {
    const session = await googleSession(kind, key)
    const url = `https://tile.googleapis.com/v1/2dtiles/{z}/{x}/{y}?session=${session}&key=${encodeURIComponent(key)}`
    return rasterStyle([url], '© Google', 22)
  }
}

// --- Catálogo -------------------------------------------------------------------------

const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services'

/** Arma la lista de mapas disponibles según la configuración del servidor y del build */
export function buildMapStyles(server: ServerInfo | undefined): MapStyleDef[] {
  const googleKey = server?.mapKeys.google ?? GOOGLE_MAPS_KEY
  const mapTilerKey = server?.mapKeys.mapTiler ?? MAPTILER_KEY
  const styles: MapStyleDef[] = [
    { id: 'dark', label: 'Oscuro', group: 'Base', load: async () => 'https://tiles.openfreemap.org/styles/dark' },
    { id: 'streets', label: 'Calles', group: 'Base', load: async () => 'https://tiles.openfreemap.org/styles/liberty' },
  ]

  if (mapTilerKey) {
    const k = encodeURIComponent(mapTilerKey)
    styles.push(
      { id: 'satellite', label: 'Satélite', group: 'Satélite', load: async () => `https://api.maptiler.com/maps/satellite/style.json?key=${k}` },
      { id: 'hybrid', label: 'Híbrido', group: 'Satélite', load: async () => `https://api.maptiler.com/maps/hybrid/style.json?key=${k}` },
    )
  } else if (THIRD_PARTY_TILES) {
    styles.push({
      id: 'satellite',
      label: 'Satélite',
      group: 'Satélite',
      load: async () =>
        rasterStyle([`${ESRI}/World_Imagery/MapServer/tile/{z}/{y}/{x}`], '© Esri, Maxar, Earthstar Geographics', 19),
    })
  }

  if (googleKey || THIRD_PARTY_TILES) {
    styles.push(
      { id: 'google-road', label: 'Google Calles', group: 'Google', load: googleStyle('road', googleKey) },
      { id: 'google-satellite', label: 'Google Satélite', group: 'Google', load: googleStyle('satellite', googleKey) },
      { id: 'google-hybrid', label: 'Google Híbrido', group: 'Google', load: googleStyle('hybrid', googleKey) },
      { id: 'google-traffic', label: 'Google Tránsito', group: 'Google', load: googleStyle('traffic', googleKey) },
    )
  }

  if (THIRD_PARTY_TILES) {
    styles.push({
      id: 'topo',
      label: 'Topográfico',
      group: 'Otros',
      load: async () => rasterStyle([`${ESRI}/World_Topo_Map/MapServer/tile/{z}/{y}/{x}`], '© Esri', 19),
    })
  }

  if (server?.mapUrl) {
    const url = server.mapUrl
    styles.push({ id: 'custom', label: 'Personalizado', group: 'Otros', load: async () => rasterStyle(customTiles(url), '') })
  }

  return styles
}

/** Equivalencia entre los ids de mapa de Traccar y los de la plataforma */
const FROM_TRACCAR: Record<string, string> = {
  googleRoad: 'google-road',
  googleSatellite: 'google-satellite',
  googleHybrid: 'google-hybrid',
  custom: 'custom',
  mapTilerHybrid: 'hybrid',
  openFreeMap: 'streets',
  osm: 'streets',
  locationIqDark: 'dark',
  carto: 'dark',
}

/** Mapa inicial: el que eligió el usuario; si no, el del servidor; si no, Oscuro */
export function initialStyleId(styles: MapStyleDef[], stored: string | null, serverDefault: string | null) {
  const exists = (id: string | null | undefined): id is string => !!id && styles.some((s) => s.id === id)
  if (exists(stored)) return stored
  const fromServer = serverDefault ? FROM_TRACCAR[serverDefault] : null
  if (exists(fromServer)) return fromServer
  return 'dark'
}

/** Color de acento actual (variable --color-brand), para que el white label también llegue al mapa */
export function accentColor() {
  const v = getComputedStyle(document.documentElement).getPropertyValue('--color-brand').trim()
  return v || '#22d3ee'
}
