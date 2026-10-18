import { ApiError } from '../types'

/** Pausa antes del único reintento de un lote */
export const RETRY_DELAY_MS = 500

/** Fallos pasajeros que justifican reintentar: sin red, plataforma sin respuesta o error 5xx. Nunca 401 ni 4xx */
export const isRetryable = (e: unknown): boolean =>
  e instanceof ApiError && (e.code === 'network' || e.code === 'unavailable' || (e.code === 'server' && e.status >= 500))
