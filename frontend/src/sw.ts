/// <reference lib="webworker" />
import { clientsClaim } from 'workbox-core'
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching'
import { NavigationRoute, registerRoute } from 'workbox-routing'

declare let self: ServiceWorkerGlobalScope

// Service worker de la PWA. Guarda solo la app (JS, CSS, íconos) para que abra al instante;
// los datos (/api), los mapas y el WebSocket siempre van a la red.
self.skipWaiting()
clientsClaim()
cleanupOutdatedCaches()
precacheAndRoute(self.__WB_MANIFEST)
registerRoute(new NavigationRoute(createHandlerBoundToURL('index.html'), { denylist: [/^\/api/, /^\/audit/, /^\/share-api/, /^\/odometer-api/, /^\/swagger/] }))

// --- Notificaciones push ---
// Las manda Traccar por Firebase (notificador "firebase") a los tokens guardados en el usuario.
// FCM entrega { notification: { title, body }, data: { eventId, event?, position? } }; se muestran
// acá en lugar de con el SDK de Firebase para controlar el ícono, el agrupado y el clic.

interface FcmPayload {
  notification?: { title?: string; body?: string }
  data?: Record<string, string>
}

/** Unidad del evento: Traccar manda el evento serializado en data.event */
function unitIdOf(data: Record<string, string> = {}): number | null {
  try {
    const id = data.event ? (JSON.parse(data.event) as { deviceId?: number }).deviceId : undefined
    return typeof id === 'number' ? id : null
  } catch {
    return null
  }
}

async function notifyWindows() {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  windows.forEach((w) => w.postMessage({ type: 'push-alert' }))
}

self.addEventListener('push', (event) => {
  let payload: FcmPayload = {}
  try {
    payload = event.data?.json() ?? {}
  } catch {
    payload = { notification: { body: event.data?.text() } }
  }
  const data = payload.data ?? {}
  const unitId = unitIdOf(data)

  event.waitUntil(
    Promise.all([
      self.registration.showNotification(payload.notification?.title || 'CAS GPS', {
        body: payload.notification?.body ?? '',
        icon: '/pwa-192x192.png',
        badge: '/badge-96x96.png',
        // Un aviso por evento; si FCM reintenta el mismo, lo reemplaza en vez de duplicarlo
        tag: data.eventId ? `event-${data.eventId}` : undefined,
        data: { url: unitId ? `/units/${unitId}` : '/' },
      }),
      // Avisa a las pestañas abiertas para que la app toque su propio sonido (en Windows la push es muda)
      notifyWindows(),
    ]),
  )
})

// Clic en el aviso: enfoca la app si ya está abierta (y la lleva a la unidad), o la abre
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = (event.notification.data as { url?: string } | null)?.url ?? '/'
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin)
      if (open) {
        await open.focus()
        await open.navigate(url).catch(() => undefined)
        return
      }
      await self.clients.openWindow(url)
    })(),
  )
})
