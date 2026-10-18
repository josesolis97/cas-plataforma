import { ChevronDown } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

/** Bloque colapsable: su contenido se monta (y consulta) recién cuando el usuario lo expande */
export function Collapsible({ title, children }: { title: string; children: (open: boolean) => ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="rounded-xl border border-line bg-elevated">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="eyebrow flex w-full items-center justify-between px-3 py-2.5 hover:!text-fg"
      >
        {title}
        <ChevronDown className={cn('size-4 transition-transform', open && 'rotate-180')} />
      </button>
      {open && <div className="border-t border-line p-3">{children(open)}</div>}
    </div>
  )
}
