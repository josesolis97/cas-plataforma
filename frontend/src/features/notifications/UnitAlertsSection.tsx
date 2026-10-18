import type { Unit } from '@/api'
import { Spinner } from '@/components/Spinner'
import { Switch } from '@/components/ui/switch'
import { useSession } from '@/features/auth/hooks'
import { errorText } from '@/lib/errors'
import { useSetUnitAlert, useUnitAlerts } from './unitAlerts'
import { alertsView, type AlertsViewRow, NO_ALERTS_TO_ASSIGN, SHARED_LINK_HINT } from './unitAlertsLogic'

/** Alertas existentes de un vehículo: las asignables tienen interruptor, las de grupo o globales un chip. Se monta solo con la sección abierta */
export function UnitAlertsSection({ unit }: { unit: Unit }) {
  const writer = !(useSession().data?.readonly ?? true)
  const { groups, alerts, key } = useUnitAlerts(unit, true)
  const save = useSetUnitAlert(unit.id, key)

  if (groups.isError || alerts.isError)
    return <LoadError onRetry={() => { void (groups.isError ? groups : alerts).refetch() }} />
  if (groups.isPending || alerts.isPending) return <Spinner className="size-3.5" />

  const view = alertsView(alerts.data ?? [], writer)
  return (
    <div className="space-y-2">
      {view.showHint && <p className="text-xs text-muted">{SHARED_LINK_HINT}</p>}
      {view.showEmpty && <p className="text-xs text-muted">{NO_ALERTS_TO_ASSIGN}</p>}
      <ul className="space-y-2">
        {view.rows.map((r) => (
          <Row key={r.id} row={r} locked={save.isPending} onToggle={(on) => save.mutate({ id: r.id, on })} />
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

function Row({ row, locked, onToggle }: { row: AlertsViewRow; locked: boolean; onToggle: (on: boolean) => void }) {
  const { view, title, channels } = row
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <div className="min-w-0 flex-1 basis-40">
        <p className="truncate text-sm">{title}</p>
        {channels && <p className="truncate text-xs text-muted">{channels}</p>}
      </div>
      {'chip' in view && <span className="shrink-0 rounded-full border border-line px-2 py-0.5 text-xs text-muted">{view.chip}</span>}
      {'state' in view && <span className="shrink-0 text-xs text-muted">{view.state}</span>}
      {'switch' in view && <Switch checked={view.on} disabled={locked} onChange={() => onToggle(!view.on)} title={row.switchTitle} aria-label={`Alerta: ${title}`} />}
    </li>
  )
}
