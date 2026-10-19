import { useEffect, useId, useRef, type ReactNode } from 'react'
import { shouldCloseMenu, useExclusiveOpen } from '@/lib/popover'
import { cn } from '@/lib/utils'

interface PopoverProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Recibe las props ARIA y el toggle que debe llevar el botón disparador */
  trigger: (props: { onClick: () => void; 'aria-expanded': boolean; 'aria-haspopup'?: 'menu' | 'dialog' }) => ReactNode
  children: ReactNode
  /** Solo si el panel es un menú ARIA real (role="menu" + flechas) o un diálogo; por defecto es un desplegable simple */
  haspopup?: 'menu' | 'dialog'
  /** Clases extra del panel (ancho, etc.) */
  className?: string
}

/** Disparador + panel flotante; se cierra con clic afuera o Esc (salvo que haya un diálogo abierto) */
export function Popover({ open, onOpenChange, trigger, children, haspopup, className }: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null)
  useExclusiveOpen(useId(), open, () => onOpenChange(false))

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (!shouldCloseMenu(e, ref.current, !!document.querySelector('[role="dialog"]'))) return
      // Esc consumido: las capas de más afuera (el cajón de la lista) no deben cerrarse también
      if (e.type === 'keydown') e.preventDefault()
      onOpenChange(false)
      // Con Esc el foco vuelve al disparador: si no, el botón enfocado del panel se desmonta y queda en <body>
      if (e.type === 'keydown') ref.current?.querySelector<HTMLElement>('[aria-expanded]')?.focus()
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open, onOpenChange])

  return (
    <div ref={ref} className="relative">
      {trigger({ onClick: () => onOpenChange(!open), 'aria-expanded': open, 'aria-haspopup': haspopup })}
      {open && (
        <div
          className={cn(
            'glass fixed inset-x-3 top-16 z-40 max-h-[calc(100dvh-5rem)] animate-fade-in overflow-y-auto rounded-xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-11 sm:w-64',
            className,
          )}
        >
          {children}
        </div>
      )}
    </div>
  )
}
