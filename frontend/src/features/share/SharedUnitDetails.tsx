import { X } from 'lucide-react'
import type { Position, Unit } from '@/api'
import { StateBadge, UnitAvatar } from '@/components/StateBadge'
import { Button } from '@/components/ui/button'
import { toCategory } from '@/lib/categories'
import { formatAgo, formatDateTime } from '@/lib/format'
import type { UnitState } from '@/lib/status'
import { Address, InstrumentsCard, MileageSection } from '@/features/unit/UnitReadouts'

interface Props {
  unit: Unit
  position: Position | undefined
  state: UnitState
  /** Vuelve a la lista; ausente cuando el link comparte una sola unidad */
  onClose?: () => void
}

/** Detalle de solo lectura de una unidad compartida: velocímetro, rumbo, motor, kilometraje y dirección */
export function SharedUnitDetails({ unit, position, state, onClose }: Props) {
  return (
    <aside className="glass flex max-h-full animate-fade-in flex-col overflow-hidden rounded-2xl">
      <header className="flex items-start gap-3 border-b border-line p-4">
        <UnitAvatar state={state} category={toCategory(unit.category)} className="size-11 rounded-2xl" />
        <div className="min-w-0 flex-1 space-y-1.5">
          <h2 className="truncate text-base font-semibold leading-tight">{unit.name}</h2>
          <div className="flex flex-wrap items-center gap-2">
            <StateBadge state={state} />
            <span className="data text-[11px] text-faint" title={formatDateTime(position?.time ?? unit.lastUpdate)}>
              {formatAgo(position?.time ?? unit.lastUpdate)}
            </span>
          </div>
        </div>
        {onClose && (
          <Button variant="ghost" size="icon-sm" onClick={onClose} title="Volver a la lista">
            <X />
          </Button>
        )}
      </header>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {position ? (
          <>
            <InstrumentsCard unit={unit} position={position} basic />
            <MileageSection unit={unit} position={position} />
            <Address position={position} />
          </>
        ) : (
          <p className="rounded-xl border border-line bg-elevated p-3 text-sm text-muted">
            Esta unidad todavía no reportó posición.
          </p>
        )}
      </div>
    </aside>
  )
}
