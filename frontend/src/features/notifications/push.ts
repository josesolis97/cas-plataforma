import { api } from '@/api'
import { FIREBASE_CONFIG, FIREBASE_VAPID_KEY } from '@/config'

// Push en este dispositivo: Firebase da un token por navegador; se guarda en el usuario de Traccar
// (atributo notificationTokens) y Traccar manda ahí las alertas activadas. El aviso lo muestra src/sw.ts.

export type PushSupport =
  | 'ok'
  /** Falta la clave Web Push en la compilación */
  | 'not-configured'
  /** El navegador no soporta push (o no es HTTPS) */
  | 'unsupported'
  /** iPhone/iPad: solo con la app instalada en la pantalla de inicio */
  | 'ios-install'

const STORAGE_KEY = 'push-token'

interface Stored {
  userId: number
  token: string
}

const isIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches

export function pushSupport(): PushSupport {
  if (!FIREBASE_VAPID_KEY) return 'not-configured'
  const capable = window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
  if (isIos() && !isStandalone()) return 'ios-install'
  return capable ? 'ok' : 'unsupported'
}

export function storedPush(userId: number): string | null {
  try {
    const s = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Stored | null
    return s?.userId === userId ? s.token : null
  } catch {
    return null
  }
}

function store(value: Stored | null) {
  try {
    if (value) localStorage.setItem(STORAGE_KEY, JSON.stringify(value))
    else localStorage.removeItem(STORAGE_KEY)
  } catch {
    // Sin almacenamiento (modo privado): el push funciona igual, solo no se recuerda el interruptor
  }
}

/** El service worker se registra al cargar la app; en desarrollo (npm run dev) no existe */
async function registration() {
  const timeout = new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error('La app no terminó de instalarse en este navegador. Recargá la página.')), 10_000),
  )
  return Promise.race([navigator.serviceWorker.ready, timeout])
}

/** Firebase se carga solo al usar push, para no sumar peso a la carga inicial */
async function messaging() {
  const [{ initializeApp, getApps }, m] = await Promise.all([import('firebase/app'), import('firebase/messaging')])
  if (!(await m.isSupported())) throw new Error('Este navegador no admite notificaciones push.')
  const app = getApps()[0] ?? initializeApp(FIREBASE_CONFIG)
  return { m, messaging: m.getMessaging(app) }
}

async function currentToken() {
  const { m, messaging: msg } = await messaging()
  return m.getToken(msg, { vapidKey: FIREBASE_VAPID_KEY, serviceWorkerRegistration: await registration() })
}

/** Pide permiso y activa el push de este dispositivo para el usuario */
export async function enablePush(userId: number) {
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') {
    throw new Error(
      permission === 'denied'
        ? 'Las notificaciones están bloqueadas para este sitio. Habilitalas desde el candado de la barra de direcciones.'
        : 'No se dio permiso para mostrar notificaciones.',
    )
  }
  const token = await currentToken()
  await api.addPushToken(token)
  // Las alertas activadas antes del push solo avisaban en pantalla
  await api.upgradeAlertsToPush()
  store({ userId, token })
}

/** Deja de mandar push a este dispositivo */
export async function disablePush(userId: number) {
  const token = storedPush(userId)
  store(null)
  if (!token) return
  await api.removePushToken(token)
  try {
    const { m, messaging: msg } = await messaging()
    await m.deleteToken(msg)
  } catch {
    // El token ya no está en el usuario, que es lo que importa
  }
}

/**
 * Al abrir la app: Firebase renueva los tokens cada tanto y el usuario puede haber quitado el
 * permiso desde el navegador. Se sincroniza el token guardado en Traccar.
 */
export async function refreshPush(userId: number) {
  const saved = storedPush(userId)
  if (!saved || pushSupport() !== 'ok') return
  if (Notification.permission !== 'granted') {
    await disablePush(userId)
    return
  }
  const token = await currentToken()
  if (token === saved) return
  await api.addPushToken(token)
  await api.removePushToken(saved)
  store({ userId, token })
}
