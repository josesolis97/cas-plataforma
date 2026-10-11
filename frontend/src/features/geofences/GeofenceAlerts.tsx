import { BellRing } from 'lucide-react'
import { Spinner } from '@/components/Spinner'
import { Switch } from '@/components/ui/switch'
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

  const onToggle = () =>
    setAlerts.mutate(
      enabled
        ? list.filter((a) => a.enabled && a.managed).map((a) => ({ key: a.key, enabled: false }))
        : list.filter((a) => !a.enabled).map((a) => ({ key: a.key, enabled: true })),
    )

  const status = alerts.isError
    ? 'No se pudo leer la configuración.'
    : setAlerts.isError
      ? `No se pudo cambiar: ${setAlerts.error.message}`
      : enabled
        ? external
          ? 'Activados (configurados desde el backend).'
          : 'Aviso en pantalla al entrar o salir.'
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
        >
          {status}
        </p>
      </div>
      {busy ? (
        <Spinner className="size-4" />
      ) : (
        <Switch checked={enabled} disabled={!canToggle} onChange={onToggle} />
      )}
    </div>
  )
}
