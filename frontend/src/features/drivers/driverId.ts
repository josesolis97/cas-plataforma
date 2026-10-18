/** Traccar exige un uniqueId distinto por conductor; se genera acá porque la plataforma no lo muestra */
export function newDriverUniqueId(): string {
  const c = globalThis.crypto as Crypto | undefined
  if (c?.randomUUID) return `drv-${c.randomUUID()}`
  if (c?.getRandomValues) {
    const hex = Array.from(c.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('')
    return `drv-${Date.now().toString(36)}${hex}`
  }
  return `drv-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`
}
