import { X } from 'lucide-react'
import { createPortal } from 'react-dom'
import { Button } from '@/components/ui/button'
import { useModal } from '@/lib/useModal'

/** Contenedor modal compartido: portal, cierre con clic afuera o Esc, y bloqueo mientras `busy` */
export function Shell({ title, busy, onClose, describedBy, children }: { title: string; busy: boolean; onClose: () => void; describedBy?: string; children: React.ReactNode }) {
  const close = () => {
    if (!busy) onClose()
  }
  const ref = useModal(close, busy)
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex animate-fade-in items-end justify-center bg-black/60 p-3 backdrop-blur-sm sm:items-center"
      onClick={close}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        aria-describedby={describedBy}
        className="glass max-h-[90dvh] w-full max-w-md space-y-4 overflow-y-auto rounded-2xl p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-start justify-between gap-3">
          <h2 className="text-base font-semibold">{title}</h2>
          <Button variant="ghost" size="icon-sm" className="max-sm:size-11" onClick={close} disabled={busy} title="Cerrar" aria-label="Cerrar">
            <X />
          </Button>
        </header>
        {children}
      </div>
    </div>,
    document.body,
  )
}
