import type { CameraRequest } from './cameraService'

export const DURATIONS = [5, 10, 15, 30]
/** Momentos rápidos, en minutos hacia atrás. El primero da tiempo a que la cámara termine de grabar. */
export const MINUTES_AGO = [2, 5, 15, 60]

/** Inicio del video en segundos unix; null si la fecha escrita no es válida */
export function videoStart(moment: string, custom: string, now = Date.now()): number | null {
  const ms = moment === 'custom' ? new Date(custom).getTime() : now - Number(moment) * 60_000
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null
}

/** La subida va a unos 30 kbps: cerca de un minuto por segundo de video */
export const videoWait = (seconds: number) => `unos ${seconds} minutos`

export const isPending = (r: CameraRequest | null | undefined) => r?.state === 'waiting' || r?.state === 'sending'
