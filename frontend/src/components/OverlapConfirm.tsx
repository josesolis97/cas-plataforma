import { Shell } from '@/components/Modal'
import { Button } from '@/components/ui/button'
import { OVERLAP_CONFIRM } from '@/lib/alertGate'

/** Asks before turning on a global alert that an admin rule may already cover for some vehicles */
export function OverlapConfirm({ onConfirm, onCancel }: { onConfirm: () => void; onCancel: () => void }) {
  return (
    <Shell title="Activar alerta" busy={false} onClose={onCancel}>
      <p className="text-sm text-muted">{OVERLAP_CONFIRM}</p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancelar
        </Button>
        <Button type="button" onClick={onConfirm}>
          Activar
        </Button>
      </div>
    </Shell>
  )
}
