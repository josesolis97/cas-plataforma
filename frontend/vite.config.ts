import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { createLogger, defineConfig, loadEnv, type ProxyOptions } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

// Un WebSocket que el navegador cierra (recarga, pestaña cerrada) mientras Traccar le sigue mandando datos
// termina en EPIPE / ECONNRESET. Es normal y no hay nada que hacer: no se registra.
const logger = createLogger()
const logError = logger.error
logger.error = (msg, options) => {
  const code = (options?.error as NodeJS.ErrnoException | null | undefined)?.code
  if (msg.includes('ws proxy') && (code === 'EPIPE' || code === 'ECONNRESET')) return
  logError(msg, options)
}

const CONNECT_TIMEOUT_MS = 10_000

// En desarrollo, /api se reenvía al servidor Traccar para que la cookie de sesión
// quede en el mismo origen (Traccar responde CORS con "*", que no admite cookies).
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const target = env.TRACCAR_URL || 'https://geo.castecnologia.com.ar'
  // Dominios con los que se entra a la app a través de un proxy (Nginx Proxy Manager…), separados por coma
  const allowedHosts = (env.ALLOWED_HOSTS ?? '')
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean)
  // Conexiones persistentes con Traccar: sin esto cada pedido abre una conexión TLS nueva
  // (con un servidor lejano son ~0,5 s extra por pedido)
  const agent = target.startsWith('https:') ? new https.Agent({ keepAlive: true }) : new http.Agent({ keepAlive: true })
  const proxy: Record<string, ProxyOptions> = {
    '/api': {
      target,
      agent,
      changeOrigin: true,
      secure: true,
      ws: true,
      cookieDomainRewrite: '',
      configure: (proxy) => {
        // Algunos proxies delante de Traccar validan el Origin del WebSocket.
        proxy.on('proxyReqWs', (req) => req.setHeader('Origin', target))
        proxy.on('proxyReq', (req) => req.setHeader('Origin', target))
        // Si Traccar no responde (servidor apagado, Tailscale caído) la conexión queda colgada:
        // se corta a los 10 s y el proxy responde 502, que la app muestra como "servidor no disponible".
        // Solo cuenta mientras conecta: un reporte largo una vez conectado no se corta.
        proxy.on('proxyReq', (_req, _incoming, _res, _options, socket) => {
          if (!socket?.connecting) return
          const timer = setTimeout(
            () => socket.destroy(new Error(`Traccar no respondió en ${CONNECT_TIMEOUT_MS} ms`)),
            CONNECT_TIMEOUT_MS,
          )
          socket.once('connect', () => clearTimeout(timer))
          socket.once('close', () => clearTimeout(timer))
        })
      },
    },
    // Geocodificación inversa: el mismo servidor publica el Nominatim propio en /nominatim/
    '/nominatim': { target, agent, changeOrigin: true, secure: true },
    // Ajuste del recorrido a las calles: OSRM propio, publicado en /osrm/match/
    '/osrm': { target, agent, changeOrigin: true, secure: true },
  }

  return {
    customLogger: logger,
    plugins: [
      react(),
      tailwindcss(),
      // App instalable (PWA) con notificaciones push. El service worker propio está en src/sw.ts
      VitePWA({
        strategies: 'injectManifest',
        srcDir: 'src',
        filename: 'sw.ts',
        registerType: 'autoUpdate',
        includeAssets: ['favicon.svg', 'apple-touch-icon-180x180.png', 'badge-96x96.png'],
        manifest: {
          name: 'CAS · Plataforma GPS',
          short_name: 'CAS GPS',
          description: 'Seguimiento de flota en tiempo real — CAS Tecnología y Seguridad',
          lang: 'es',
          start_url: '/',
          scope: '/',
          display: 'standalone',
          orientation: 'any',
          background_color: '#05070b',
          theme_color: '#05070b',
          icons: [
            { src: 'pwa-64x64.png', sizes: '64x64', type: 'image/png' },
            { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
            { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
            { src: 'maskable-icon-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
        },
        injectManifest: {
          globPatterns: ['**/*.{js,css,html,svg,png,woff2,mp3}'],
          globIgnores: ['swagger/**'],
          // MapLibre pesa más que el límite por defecto (2 MB)
          maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
        },
      }),
    ],
    // MapLibre 6 carga su worker como módulo aparte; el pre-empaquetado de Vite no lo copia
    optimizeDeps: { exclude: ['maplibre-gl'] },
    // El worker de MapLibre es un módulo ES (src/components/map/worker.ts)
    worker: { format: 'es' },
    resolve: {
      alias: { '@': path.resolve(import.meta.dirname, 'src') },
    },
    server: {
      host: true,
      allowedHosts,
      proxy,
    },
    // npm run build && npm run preview: versión compilada, mucho más rápida a distancia
    preview: {
      host: true,
      allowedHosts,
      proxy,
    },
  }
})
