// Configuración de compilación (variables VITE_* en .env / .env.local)

/**
 * Habilita teselas de terceros sin clave: Google (URLs no oficiales) y Esri/ArcGIS.
 * Sirven para empezar, pero sus condiciones no permiten este uso en un producto comercial:
 * antes del lanzamiento conviene poner VITE_THIRD_PARTY_TILES=false y usar claves oficiales.
 */
export const THIRD_PARTY_TILES = import.meta.env.VITE_THIRD_PARTY_TILES !== 'false'

/** Claves de respaldo si el servidor Traccar no tiene googleKey / mapTilerKey en sus atributos */
export const GOOGLE_MAPS_KEY = import.meta.env.VITE_GOOGLE_MAPS_KEY || null
export const MAPTILER_KEY = import.meta.env.VITE_MAPTILER_KEY || null
