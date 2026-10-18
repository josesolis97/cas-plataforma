import { BellRing } from 'lucide-react'
import { useState } from 'react'
import { OverlapConfirm } from '@/components/OverlapConfirm'
import { Spinner } from '@/components/Spinner'
import { Switch } from '@/components/ui/switch'
import { OVERLAP_HINT } from '@/lib/alertGate'
import { errorText } from '@/lib/errors'
import { cn } from '@/lib/utils'
import { useGeofenceAlerts, useSetGeofenceAlerts } from './hooks'

/**
 * Interruptor de los avisos de entrada y salida. Traccar solo manda por WebSocket los eventos que
 * tienen una notificación con canal "web"; esto la crea (o la borra) para el usuario actual.
 */
export function GeofenceAlerts({ readonly }: { readonly: boolean }) {
  const alerts = useGeofenceAlerts()
  const setAlerts = useSetGeofenceAlerts()

  const list = alerts.data ?? []
  const enabled = list.length > 0 && list.every((a) => a.enabled)
  const partial = !enabled && list.some((a) => a.enabled)
  // Si alguno se configuró en Traccar, desde acá no se apaga
  const external = list.some((a) => a.enabled && !a.managed)
  const busy = alerts.isPending || setAlerts.isPending
  const canToggle = !readonly && !busy && !(enabled && external)

  const [asking, setAsking] = useState(false)
  const mayOverlap = list.some((a) => !a.enabled && a.mayOverlap)

  const onToggle = (confirmed: boolean) =>
    setAlerts.mutate(
      {
        changes: enabled
          ? list.filter((a) => a.enabled && a.managed).map((a) => ({ key: a.key, enabled: false }))
          : list.filter((a) => !a.enabled).map((a) => ({ key: a.key, enabled: true })),
        alerts: list,
        confirmed,
      },
      { onSuccess: (result) => setAsking(result === 'confirm') },
    )

  const status = alerts.isError
    ? 'No se pudo leer la configuración.'
    : setAlerts.isError
      ? `No se pudo cambiar: ${errorText(setAlerts.error)}`
      : enabled
        ? external
          ? 'Activados (configurados desde el backend).'
          : 'Aviso en pantalla al entrar o salir.'
        : mayOverlap
          ? OVERLAP_HINT
          : partial
            ? 'Solo uno de los dos está activo.'
            : 'Desactivados.'

  return (
    <div className="flex items-center gap-3 border-t border-line px-3 py-2.5">
      <BellRing className={cn('size-4 shrink-0', enabled ? 'text-brand' : 'text-faint')} />
      <div className="min-w-0 flex-1 leading-tight">
        <p className="text-xs font-medium">Alertas de entrada y salida</p>
        <p
          className={cn('truncate text-[11px]', alerts.isError || setAlerts.isError ? 'text-red-400' : 'text-muted')}
          title={status}
          role={setAlerts.isError ? 'alert' : undefined}
        >
          {status}
        </p>
      </div>
      {busy ? (
        <Spinner className="size-4" />
      ) : (
        <Switch checked={enabled} disabled={!canToggle} onChange={() => onToggle(false)} />
      )}
      {asking && (
        <OverlapConfirm
          name="Alertas de entrada y salida"
          onCancel={() => setAsking(false)}
          onConfirm={() => {
            setAsking(false)
            onToggle(true)
          }}
        />
      )}
    </div>
  )
}
