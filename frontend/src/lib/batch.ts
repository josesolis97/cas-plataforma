import { mapLimit } from './async'

export interface BatchResult<T, R> {
  ok: { item: T; value: R }[]
  failed: { item: T; error: unknown }[]
}

/**
 * Ejecuta `fn` por cada item con a lo sumo `limit` en paralelo. Nunca rechaza: los fallos se devuelven con su item,
 * así reintentar solo los fallidos es volver a llamar con `failed.map((f) => f.item)`.
 */
export async function runBatch<T, R>(
  items: T[],
  fn: (item: T) => Promise<R>,
  opts: { limit: number; onProgress?: (done: number, total: number) => void },
): Promise<BatchResult<T, R>> {
  let done = 0
  const settled = await mapLimit(items, opts.limit, async (item) => {
    try {
      return { item, value: await fn(item), error: undefined, failed: false as const }
    } catch (error) {
      return { item, value: undefined, error, failed: true as const }
    } finally {
      opts.onProgress?.(++done, items.length)
    }
  })
  const result: BatchResult<T, R> = { ok: [], failed: [] }
  for (const s of settled) {
    if (s.failed) result.failed.push({ item: s.item, error: s.error })
    else result.ok.push({ item: s.item, value: s.value as R })
  }
  return result
}
