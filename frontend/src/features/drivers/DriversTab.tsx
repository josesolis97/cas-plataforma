import { Car, Pencil, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type { Driver } from '@/api'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { useSession } from '@/features/auth/hooks'
import { DriverVehiclesDialog } from './DriverVehiclesDialog'
import { DriverDeleteDialog, DriverNameDialog } from './DriverDialog'
import { SHARED_HINT, sortDrivers } from './driverRules'
import { useDrivers } from './hooks'

type Dialog = { kind: 'new' } | { kind: 'rename' | 'delete' | 'units'; driver: Driver }

export function DriversTab() {
  const writer = !(useSession().data?.readonly ?? true)
  const drivers = useDrivers()
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const close = () => setDialog(null)
  const list = sortDrivers(drivers.data ?? [])

  return (
    <section className="space-y-3">
      <p className="text-xs text-muted">{SHARED_HINT}</p>
      {writer && (
        <Button size="sm" onClick={() => setDialog({ kind: 'new' })}>
          <Plus />
          Nuevo conductor
        </Button>
      )}
      {drivers.isPending ? (
        <Spinner />
      ) : drivers.isError ? (
        <p className="text-xs text-red-400">
          No se pudieron cargar los conductores.{' '}
          <button type="button" className="font-medium text-brand hover:underline" onClick={() => drivers.refetch()}>
            Reintentar
          </button>
        </p>
      ) : list.length === 0 ? (
        <p className="rounded-xl border border-line bg-elevated p-3 text-sm text-muted">Todavía no hay conductores.</p>
      ) : (
        <ul className="glass divide-y divide-line rounded-2xl">
          {list.map((d) => (
            <li key={d.id} className="flex items-center gap-2 px-3 py-2.5">
              <span className="min-w-0 flex-1 truncate text-sm">{d.name}</span>
              {writer && (
                <>
                  <Button variant="ghost" size="sm" className="max-sm:h-11" aria-label={`Vehículos de ${d.name}`} onClick={() => setDialog({ kind: 'units', driver: d })}>
                    <Car />
                    Vehículos
                  </Button>
                  <Button variant="ghost" size="icon-sm" className="max-sm:size-11" title="Renombrar" aria-label={`Renombrar ${d.name}`} onClick={() => setDialog({ kind: 'rename', driver: d })}>
                    <Pencil />
                  </Button>
                  <Button variant="ghost" size="icon-sm" className="max-sm:size-11" title="Eliminar" aria-label={`Eliminar ${d.name}`} onClick={() => setDialog({ kind: 'delete', driver: d })}>
                    <Trash2 />
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {dialog?.kind === 'new' && <DriverNameDialog drivers={drivers.data ?? []} onClose={close} />}
      {dialog?.kind === 'rename' && <DriverNameDialog driver={dialog.driver} drivers={drivers.data ?? []} onClose={close} />}
      {dialog?.kind === 'units' && <DriverVehiclesDialog driver={dialog.driver} onClose={close} />}
      {dialog?.kind === 'delete' && <DriverDeleteDialog driver={dialog.driver} onClose={close} />}
    </section>
  )
}
