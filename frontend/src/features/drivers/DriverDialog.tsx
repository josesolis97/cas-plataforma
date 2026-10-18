import { useState } from 'react'
import type { Driver } from '@/api'
import { Shell } from '@/components/Modal'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Input, Label } from '@/components/ui/input'
import { errorText } from '@/lib/errors'
import { isUnchangedName } from '@/lib/names'
import { deleteDriverCopy, validateDriverName } from './driverRules'
import { useDriverMutations } from './hooks'

/** Creates a driver, or renames it when `driver` is given */
export function DriverNameDialog({ driver, drivers, onClose }: { driver?: Driver; drivers: Driver[]; onClose: () => void }) {
  const { create, rename } = useDriverMutations()
  const [name, setName] = useState(driver?.name ?? '')
  const m = driver ? rename : create
  const invalid = validateDriverName(name, drivers, driver?.id)
  const unchanged = isUnchangedName(name, driver?.name)
  const submit = () => {
    if (invalid || unchanged || m.isPending) return
    const done = { onSuccess: onClose }
    if (driver) rename.mutate({ id: driver.id, name: name.trim() }, done)
    else create.mutate(name.trim(), done)
  }
  return (
    <Shell title={driver ? 'Renombrar conductor' : 'Nuevo conductor'} busy={m.isPending} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <div className="space-y-1.5">
          <Label htmlFor="driver-name">Nombre</Label>
          <Input id="driver-name" value={name} onChange={(e) => setName(e.target.value)} />
          {name && invalid && <p role="alert" className="text-xs text-red-400">{invalid}</p>}
        </div>
        {m.isError && <p role="alert" className="text-xs text-red-400">{errorText(m.error)}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={m.isPending}>
            Cancelar
          </Button>
          <Button type="submit" disabled={!!invalid || unchanged || m.isPending}>
            {m.isPending && <Spinner />}
            Guardar
          </Button>
        </div>
      </form>
    </Shell>
  )
}

/** Confirm dialog: deleting removes the driver for every user and vehicle */
export function DriverDeleteDialog({ driver, onClose }: { driver: Driver; onClose: () => void }) {
  const { remove } = useDriverMutations()
  return (
    <Shell title="Eliminar conductor" busy={remove.isPending} onClose={onClose}>
      <p className="text-sm text-muted">{deleteDriverCopy(driver.name)}</p>
      {remove.isError && <p role="alert" className="text-xs text-red-400">{errorText(remove.error)}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose} disabled={remove.isPending}>
          Cancelar
        </Button>
        <Button type="button" disabled={remove.isPending} onClick={() => remove.mutate(driver.id, { onSuccess: onClose })}>
          {remove.isPending && <Spinner />}
          {remove.isError ? 'Reintentar' : 'Eliminar'}
        </Button>
      </div>
    </Shell>
  )
}
