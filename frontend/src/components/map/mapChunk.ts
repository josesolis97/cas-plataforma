import { createLoader } from './loader'

/** Chunk con maplibre-gl y el mapa; se carga aparte para que el login y el shell no lo descarguen */
export const mapChunk = createLoader(() => import('./MapCanvasImpl'))

/** Empieza a bajar el mapa en segundo plano: al entrar a una pantalla con mapa el chunk ya está en camino */
export const prefetchMap = mapChunk.prefetch
