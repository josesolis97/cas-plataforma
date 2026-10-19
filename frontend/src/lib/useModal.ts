import { useEffect, useRef } from 'react'

/**
 * Keyboard and focus behavior of a dialog: Escape closes (unless busy), the first field gets the focus on open
 * and the element that opened the dialog gets it back on close.
 */
export function useModal(onClose: () => void, busy: boolean) {
  const ref = useRef<HTMLDivElement>(null)
  const latest = useRef({ onClose, busy })

  useEffect(() => {
    latest.current = { onClose, busy }
  })

  useEffect(() => {
    const trigger = document.activeElement as HTMLElement | null
    ref.current?.querySelector<HTMLElement>('input, textarea, button:not([disabled])')?.focus()
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || latest.current.busy) return
      e.preventDefault()
      latest.current.onClose()
    }
    // En document (no window): corre antes que los oyentes de window, como el cajón de la lista
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('keydown', esc)
      trigger?.focus?.()
    }
  }, [])

  return ref
}
