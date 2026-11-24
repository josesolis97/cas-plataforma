import { useId, useState } from 'react'
import { useNavigate } from 'react-router'
import { Shell } from '@/components/Modal'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { fieldClass, Input, Label } from '@/components/ui/input'
import { UnitSelect } from '@/features/live/UnitSelect'
import { errorText } from '@/lib/errors'
import { cn } from '@/lib/utils'
import { localInputToIso, moveItem, validateOpenTripDialog, type FormErrors } from './form'
import { useGeofences, useOpenTrip } from './hooks'
import type { Geofence } from './service'
import { StopPlanner } from './StopPlanner'

/** Opens a trip for a unit: optional start time and notes, plus the stops to plan, in order */
export function OpenTripDialog({ onClose }: { onClose: () => void }) {
  const id = useId()
  const navigate = useNavigate()
  const geofences = useGeofences()
  const [deviceId, setDeviceId] = useState('')
  const [startedAtLocal, setStartedAtLocal] = useState('')
  const [notes, setNotes] = useState('')
  const [plan, setPlan] = useState<Geofence[]>([])
  const [shown, setShown] = useState<FormErrors>({})
  const open = useOpenTrip(Number(deviceId))
  const busy = open.isPending

  const fieldError = (key: string) =>
    shown[key] ? (
      <p id={`${id}-${key}-err`} role="alert" className="text-xs text-red-400">
        {shown[key]}
      </p>
    ) : null
  const invalid = (key: string) => (shown[key] ? { 'aria-invalid': true, 'aria-describedby': `${id}-${key}-err` } : {})

  const submit = () => {
    const errors = validateOpenTripDialog({ deviceId, startedAtLocal, notes, stopIds: plan.map((g) => g.id) }, new Date())
    setShown(errors)
    if (busy || Object.keys(errors).length) return
    open.mutate(
      { startedAt: localInputToIso(startedAtLocal), notes: notes.trim() || null, stops: plan.map((g) => g.id) },
      { onSuccess: (trip) => navigate(`/trips/${trip.id}`) },
    )
  }

  return (
    <Shell title="Abrir viaje" busy={busy} onClose={onClose}>
      <form
        className="space-y-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-unit`}>Unidad</Label>
          <UnitSelect id={`${id}-unit`} value={deviceId} onChange={setDeviceId} />
          {fieldError('deviceId')}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-start`}>Inicio (opcional)</Label>
          <Input id={`${id}-start`} type="datetime-local" value={startedAtLocal} onChange={(e) => setStartedAtLocal(e.target.value)} {...invalid('startedAt')} />
          <p className="text-[11px] text-faint">Si lo dejás vacío, el viaje empieza ahora. Como máximo 72 horas atrás.</p>
          {fieldError('startedAt')}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-notes`}>Notas (opcional)</Label>
          <textarea id={`${id}-notes`} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} className={cn(fieldClass, 'h-auto py-2')} {...invalid('notes')} />
          {fieldError('notes')}
        </div>
        <div className="space-y-1.5">
          <Label>Paradas</Label>
          <StopPlanner
            stops={plan.map((g) => ({ key: g.id, name: g.name, supported: g.supported }))}
            geofences={geofences.data?.geofences}
            geofencesError={geofences.isError ? errorText(geofences.error) : null}
            canEdit
            busy={busy}
            takenIds={plan.map((g) => g.id)}
            onAdd={(gid) => setPlan((p) => (p.some((g) => g.id === gid) ? p : [...p, ...(geofences.data?.geofences.filter((g) => g.id === gid) ?? [])]))}
            onMove={(from, to) => setPlan((p) => moveItem(p, from, to))}
            onRemove={(i) => setPlan((p) => p.filter((_, j) => j !== i))}
          />
          {fieldError('stops')}
        </div>
        {open.isError && (
          <p role="alert" className="text-xs text-red-400">
            {errorText(open.error)}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button type="submit" disabled={busy}>
            {busy && <Spinner />}
            Abrir viaje
          </Button>
        </div>
      </form>
    </Shell>
  )
}

