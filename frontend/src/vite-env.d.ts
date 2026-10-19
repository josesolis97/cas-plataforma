/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Solo lo fija el webServer de Playwright (expone el mapa a los e2e) */
  readonly VITE_E2E?: string
  readonly VITE_THIRD_PARTY_TILES?: string
  readonly VITE_GOOGLE_MAPS_KEY?: string
  readonly VITE_MAPTILER_KEY?: string
  readonly VITE_FIREBASE_API_KEY?: string
  readonly VITE_FIREBASE_PROJECT_ID?: string
  readonly VITE_FIREBASE_SENDER_ID?: string
  readonly VITE_FIREBASE_APP_ID?: string
  readonly VITE_FIREBASE_VAPID_KEY?: string
}
