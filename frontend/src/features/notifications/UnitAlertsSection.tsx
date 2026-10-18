import type { Unit } from '@/api'
import type { VehicleAlert } from '@/api/types'
import { Spinner } from '@/components/Spinner'
import { Switch } from '@/components/ui/switch'
import { useSession } from '@/features/auth/hooks'
import { errorText } from '@/lib/errors'
import { alertLabel } from './alertLabel'
import { useSetUnitAlert, useUnitAlerts } from './unitAlerts'
import { alertRow, NO_ALERTS_TO_ASSIGN, SHARED_LINK_HINT, unitAlertsEmpty } from './unitAlertsLogic'

/** Existing alerts of a vehicle: assignable ones get a switch, group/global ones a chip. Mounts only while its section is open */
export function UnitAlertsSection({ unit }: { unit: Unit }) {
  const writer = !(useSession().data?.readonly ?? true)
  const { groups, alerts, key } = useUnitAlerts(unit, true)
  const save = useSetUnitAlert(unit.id, key)

  if (groups.isError || alerts.isError)
    return <LoadError onRetry={() => { void (groups.isError ? groups : alerts).refetch() }} />
  if (groups.isPending || alerts.isPending) return <Spinner className="size-3.5" />

  const rows = alerts.data ?? []
  return (
    <div className="space-y-2">
      {writer && !unitAlertsEmpty(rows) && <p className="text-xs text-muted">{SHARED_LINK_HINT}</p>}
      {unitAlertsEmpty(rows) && <p className="text-xs text-muted">{NO_ALERTS_TO_ASSIGN}</p>}
      <ul className="space-y-2">
        {rows.map((a) => (
          <Row key={a.id} alert={a} writer={writer} pending={save.isPending && save.variables?.id === a.id} onToggle={(on) => save.mutate({ id: a.id, on })} />
        ))}
      </ul>
      {save.isError && <p role="alert" className="text-xs text-red-400">{errorText(save.error)}</p>}
    </div>
  )
}

function LoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <p role="alert" className="text-xs text-red-400">
      No se pudieron cargar las alertas.{' '}
      <button type="button" className="font-medium text-brand hover:underline" onClick={onRetry}>
        Reintentar
      </button>
    </p>
  )
}

function Row({ alert, writer, pending, onToggle }: { alert: VehicleAlert; writer: boolean; pending: boolean; onToggle: (on: boolean) => void }) {
  const { title, channels } = alertLabel(alert)
  const view = alertRow(alert, writer)
  return (
    <li className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="truncate text-sm">{title}</p>
        {channels && <p className="truncate text-xs text-muted">{channels}</p>}
      </div>
      {'chip' in view && <span className="shrink-0 rounded-full border border-line px-2 py-0.5 text-xs text-muted">{view.chip}</span>}
      {'state' in view && <span className="shrink-0 text-xs text-muted">{view.state}</span>}
      {'switch' in view && <Switch checked={view.on} disabled={pending} onChange={() => onToggle(!view.on)} title={view.on ? 'Quitar de esta unidad' : 'Asignar a esta unidad'} />}
    </li>
  )
}
