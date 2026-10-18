import { mapLimit } from './async'

export interface BatchResult<T, R> {
  ok: { item: T; value: R }[]
  failed: { item: T; error: unknown }[]
  /** Error que cortó la tanda (ver `fatal`); los items que no llegaron a correr no están ni en ok ni en failed */
  fatal?: unknown
}

/**
 * Ejecuta `fn` por cada item con a lo sumo `limit` en paralelo. Nunca rechaza: los fallos se devuelven con su item,
 * así reintentar solo los fallidos es volver a llamar con `failed.map((f) => f.item)`.
 * Si `fatal(error)` da true (p. ej. sesión vencida) no se lanzan más items y el error se devuelve en `fatal`.
 */
export async function runBatch<T, R>(
  items: T[],
  fn: (item: T) => Promise<R>,
  opts: { limit: number; fatal?: (error: unknown) => boolean; onProgress?: (done: number, total: number) => void },
): Promise<BatchResult<T, R>> {
  let done = 0
  let stopped = false
  let fatal: { error: unknown } | undefined
  const settled = await mapLimit(items, opts.limit, async (item) => {
    if (stopped) return null
    try {
      return { item, value: await fn(item), error: undefined, failed: false as const }
    } catch (error) {
      if (opts.fatal?.(error)) {
        stopped = true
        fatal ??= { error }
      }
      return { item, value: undefined, error, failed: true as const }
    } finally {
      opts.onProgress?.(++done, items.length)
    }
  })
  const result: BatchResult<T, R> = { ok: [], failed: [] }
  if (fatal) result.fatal = fatal.error
  for (const s of settled) {
    if (!s) continue
    if (s.failed) result.failed.push({ item: s.item, error: s.error })
    else result.ok.push({ item: s.item, value: s.value as R })
  }
  return result
}
