import type { OsrmResponse } from '@/lib/matchRoute'

// Map matching contra el OSRM propio (nginx lo publica en /osrm/match/). `url` ya viene armado por buildMatchUrl.

const MAX_RETRIES = 3
const MAX_DELAY_MS = 10_000

/** Espera antes de reintentar un 429: el Retry-After del servidor (segundos) o un retroceso 1 s, 2 s, 4 s */
export function retryDelayMs(retryAfter: string | null, attempt: number) {
  const seconds = Number(retryAfter)
  if (retryAfter && Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, MAX_DELAY_MS)
  return Math.min(1000 * 2 ** attempt, MAX_DELAY_MS)
}

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(signal.reason)
      },
      { once: true },
    )
  })

/** Un 429 (límite de pedidos de nginx) se reintenta hasta 3 veces; cualquier otro error HTTP o de red rechaza */
export async function fetchOsrmMatch(url: string, signal?: AbortSignal): Promise<OsrmResponse> {
  let res = await fetch(url, { headers: { Accept: 'application/json' }, signal })
  for (let attempt = 0; res.status === 429 && attempt < MAX_RETRIES; attempt++) {
    await wait(retryDelayMs(res.headers.get('Retry-After'), attempt), signal)
    res = await fetch(url, { headers: { Accept: 'application/json' }, signal })
  }
  // OSRM contesta 400 con code "NoMatch"/"NoSegment" cuando no encuentra camino: es una respuesta utilizable (queda el tramo recto)
  if (!res.ok && res.status !== 400) throw new Error(`OSRM ${res.status}`)
  return (await res.json()) as OsrmResponse
}
