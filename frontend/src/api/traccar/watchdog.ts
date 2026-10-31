/**
 * Silence detector: calls onSilence if touch() is not called again within timeoutMs.
 * It fires once per arming; the caller re-arms it with touch() (e.g. on the next socket open).
 */
export function createWatchdog(timeoutMs: number, onSilence: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = () => {
    clearTimeout(timer)
    timer = undefined
  }
  const touch = () => {
    stop()
    timer = setTimeout(() => {
      timer = undefined
      onSilence()
    }, timeoutMs)
  }
  return { touch, stop }
}
