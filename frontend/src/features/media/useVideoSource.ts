import { useEffect, useState } from 'react'
import type { MediaFile } from '@/api'
import { needsConversion } from '@/lib/media'

const RETRY_MS = 15_000
const MAX_RETRIES = 10

/**
 * Dirección del video, con reintentos mientras el servidor termina de convertirlo.
 * Un video recién llegado da error hasta que aparece su copia .mp4.
 */
export function useVideoSource(file: MediaFile) {
  const [attempt, setAttempt] = useState({ url: file.url, retries: 0, failed: false })
  // Si cambió el archivo, lo guardado es del anterior
  const { retries, failed } = attempt.url === file.url ? attempt : { retries: 0, failed: false }
  const converting = failed && needsConversion(file.file) && retries < MAX_RETRIES

  useEffect(() => {
    if (!converting) return
    const timer = setTimeout(() => setAttempt({ url: file.url, retries: retries + 1, failed: false }), RETRY_MS)
    return () => clearTimeout(timer)
  }, [converting, file.url, retries])

  return {
    // El parámetro evita que el navegador repita el error que tenga guardado
    src: retries > 0 ? `${file.url}?r=${retries}` : file.url,
    failed: failed && !converting,
    converting,
    onError: () => setAttempt({ url: file.url, retries, failed: true }),
  }
}
