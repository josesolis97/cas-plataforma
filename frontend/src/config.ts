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

/**
 * Firebase (notificaciones push). Estos datos son públicos por diseño: identifican el proyecto,
 * no dan acceso. Lo que permite enviar es la cuenta de servicio, que vive solo en Traccar.
 */
export const FIREBASE_CONFIG = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || 'AIzaSyBUgGtth_VlWRoZKx1fItrL36BIy6qpsvc',
  authDomain: 'controlcas-beb93.firebaseapp.com',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || 'controlcas-beb93',
  messagingSenderId: import.meta.env.VITE_FIREBASE_SENDER_ID || '86695624705',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || '1:86695624705:web:de47d44832ce829c38c000',
}

/** Clave pública "Web Push" del proyecto (Firebase → Cloud Messaging → Certificados push web) */
export const FIREBASE_VAPID_KEY =
  import.meta.env.VITE_FIREBASE_VAPID_KEY ||
  'BDzqLaoaqnVW9BH3xlw4Hwm5fqk473U1vPAY_R6opoP4no-edHDopkYB8P-pd0Dgn6QQvonOtQk0LaN72FdgZcc'

/**
 * Avisos por WhatsApp. Necesitan el servicio puente (cas-notify) conectado al canal SMS del
 * backend: mientras no esté, queda en false y el panel solo pide el celular para tenerlo cargado.
 */
export const WHATSAPP_ENABLED = import.meta.env.VITE_WHATSAPP === 'true'
