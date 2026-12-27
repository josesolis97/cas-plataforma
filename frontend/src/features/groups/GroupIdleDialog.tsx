import { useState } from 'react'
import type { Group } from '@/api'
import { Shell } from '@/components/Modal'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Input, Label } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { errorText } from '@/lib/errors'
import { useGroupMutations } from './hooks'
import { IDLE_DEFAULT_MINUTES, idleMinutesError } from './groupRules'

/** Activa o desactiva el control de ralentí del grupo (aviso push y reporte). Solo administradores */
export function GroupIdleDialog({ group, fullName, onClose }: { group: Group; fullName: string; onClose: () => void }) {
  const { setIdle } = useGroupMutations()
  const [on, setOn] = useState(group.idleMinutes !== undefined)
  const [minutes, setMinutes] = useState(String(group.idleMinutes ?? IDLE_DEFAULT_MINUTES))
  const invalid = on ? idleMinutesError(minutes) : null
  const unchanged = on ? group.idleMinutes === Number(minutes) : group.idleMinutes === undefined
  const submit = () => {
    if (invalid || unchanged || setIdle.isPending) return
    setIdle.mutate({ id: group.id, minutes: on ? Number(minutes) : null }, { onSuccess: onClose })
  }
  return (
    <Shell title="Control de ralentí" busy={setIdle.isPending} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <p className="text-sm text-muted">
          Grupo <span className="font-medium text-fg">{fullName}</span>: aviso push cuando un vehículo queda detenido con el motor encendido, y
          el reporte Ralentí con el historial.
        </p>
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="group-idle-switch">Activado</Label>
          <Switch aria-label="Control de ralentí activado" checked={on} disabled={setIdle.isPending} onChange={() => setOn(!on)} />
        </div>
        {on && (
          <div className="space-y-1.5">
            <Label htmlFor="group-idle-minutes">Minutos para avisar</Label>
            <Input id="group-idle-minutes" type="number" inputMode="numeric" min={1} max={120} value={minutes} onChange={(e) => setMinutes(e.target.value)} />
            {invalid && <p role="alert" className="text-xs text-red-400">{invalid}</p>}
            <p className="text-xs text-muted">
              El aviso lo genera cada equipo: los minutos tienen que coincidir con los configurados en los Teltonika (parámetro 11205, en
              segundos). Cambiarlos acá no reconfigura los equipos.
            </p>
          </div>
        )}
        {setIdle.isError && <p role="alert" className="text-xs text-red-400">{errorText(setIdle.error)}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={setIdle.isPending}>
            Cancelar
          </Button>
          <Button type="submit" disabled={!!invalid || unchanged || setIdle.isPending}>
            {setIdle.isPending && <Spinner />}
            Guardar
          </Button>
        </div>
      </form>
    </Shell>
  )
}
