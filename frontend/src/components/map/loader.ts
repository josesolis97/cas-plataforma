/** Un import dinámico que se ejecuta una sola vez; prefetch() lo adelanta para que el primer load() ya lo encuentre en vuelo */
export function createLoader<T>(importer: () => Promise<T>) {
  let pending: Promise<T> | null = null
  const load = () => {
    pending ??= importer().catch((e) => {
      // Un fallo (red caída) no se cachea: el próximo intento vuelve a pedir el chunk
      pending = null
      throw e
    })
    return pending
  }
  return {
    load,
    prefetch: () => {
      load().catch(() => {})
    },
  }
}
