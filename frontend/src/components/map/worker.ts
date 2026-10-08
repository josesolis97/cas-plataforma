import { setWorkerUrl } from 'maplibre-gl'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'

// MapLibre 6 busca su worker como archivo vecino (new URL('./maplibre-gl-worker.mjs', import.meta.url)),
// algo que Vite no detecta al compilar: el archivo no se copiaba y el mapa no cargaba en producción.
// Con ?worker&url Vite lo empaqueta aparte (con el código compartido incluido) y nos da su URL.
setWorkerUrl(workerUrl)
