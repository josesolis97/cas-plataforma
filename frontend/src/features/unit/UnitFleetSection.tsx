import { ChevronDown } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { Unit } from '@/api'
import { cn } from '@/lib/utils'
import { UnitDriverSelect } from '@/features/drivers/UnitDriverSelect'
import { UnitAlertsSection } from '@/features/notifications/UnitAlertsSection'
import { UnitGroupSelect } from '@/features/groups/UnitGroupSelect'

/** Collapsible block: its content mounts (and fetches) only once the user expands it */
function Collapsible({ title, children }: { title: string; children: (open: boolean) => ReactNode }) {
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

/** Fleet admin sections of the vehicle panel; every section is lazy and lives in its own file */
export function UnitFleetSection({ unit }: { unit: Unit }) {
  return (
    <section className="space-y-2">
      <Collapsible title="Grupo">{() => <UnitGroupSelect unit={unit} />}</Collapsible>
      <Collapsible title="Conductor">{() => <UnitDriverSelect unit={unit} />}</Collapsible>
      <Collapsible title="Alertas">{() => <UnitAlertsSection unit={unit} />}</Collapsible>
    </section>
  )
}
