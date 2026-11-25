import { useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { Shell } from '@/components/Modal'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Input, Label } from '@/components/ui/input'
import { runRetry } from './closeFlow'
import { CloseFailure } from './CloseFailure'
import { localInputToIso, validateClose } from './form'
import { tripKeys, useCloseTrip } from './hooks'
import type { Trip } from './service'

/** Confirms the close. The end is optional (blank closes now); retryable refusals offer "Reintentar" instead of repeating on their own. */
export function CloseDialog({ trip, onClose }: { trip: Trip; onClose: () => void }) {
  const id = useId()
  const qc = useQueryClient()
  const close = useCloseTrip(trip.id)
  const [endedAtLocal, setEndedAtLocal] = useState('')
  const [invalid, setInvalid] = useState<string | null>(null)
  const busy = close.isPending

  const send = () => close.mutateAsync(localInputToIso(endedAtLocal)).then(onClose, () => undefined)
  const submit = () => {
    const problem = validateClose(endedAtLocal, trip.startedAt, new Date())
    setInvalid(problem)
    if (!busy && !problem) void send()
  }
  const retry = () => {
    if (close.error) void runRetry(close.error, { reload: () => qc.refetchQueries({ queryKey: tripKeys.detail(trip.id) }), retry: send })
  }

  return (
    <Shell title="Cerrar viaje" busy={busy} onClose={onClose} describedBy={`${id}-desc`}>
      <form
        className="space-y-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <p id={`${id}-desc`} className="text-sm text-muted">
          Al cerrar se calculan y guardan el veredicto de temperatura y el resultado de cada parada. Después no se puede modificar el viaje.
        </p>
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-end`}>Fin (opcional)</Label>
          <Input id={`${id}-end`} type="datetime-local" value={endedAtLocal} disabled={busy} onChange={(e) => setEndedAtLocal(e.target.value)} aria-invalid={invalid ? true : undefined} />
          <p className="text-[11px] text-faint">Si lo dejás vacío, el viaje termina ahora.</p>
          {invalid && (
            <p role="alert" className="text-xs text-red-400">
              {invalid}
            </p>
          )}
        </div>
        <CloseFailure error={close.error} busy={busy} onRetry={retry} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button type="submit" disabled={busy}>
            {busy && <Spinner />}
            Cerrar viaje
          </Button>
        </div>
      </form>
    </Shell>
  )
}
