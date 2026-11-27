import { useState } from 'react'
import { Link } from 'react-router'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { fieldClass, Label } from '@/components/ui/input'
import { dayjs } from '@/lib/format'
import { errorText } from '@/lib/errors'
import { useLive } from '@/stores/live'
import { cn } from '@/lib/utils'
import { Badge } from './Badge'
import { canEditTrip, closeDialogOpen } from './closeFlow'
import { CloseDialog } from './CloseDialog'
import { ClosedStops } from './ClosedStops'
import { LIMITS, moveItem } from './form'
import { useAddStop, useGeofences, usePatchTrip, useRemoveStop, useReorderStops } from './hooks'
import { RemitosSection } from './RemitosSection'
import type { Trip } from './service'
import { readStops } from './snapshot'
import { tripVerdictMeta } from './status'
import { StopPlanner } from './StopPlanner'

const when = (iso: string) => dayjs(iso).format('DD/MM/YYYY HH:mm')

function NotesEditor({ trip }: { trip: Trip }) {
  const patch = usePatchTrip(trip.id)
  const [notes, setNotes] = useState(trip.notes ?? '')
  const tooLong = [...notes.trim()].length > LIMITS.notes
  const unchanged = notes.trim() === (trip.notes ?? '')
  return (
    <form
      className="space-y-1.5"
      onSubmit={(e) => {
        e.preventDefault()
        if (!tooLong && !unchanged) patch.mutate(notes.trim() || null)
      }}
    >
      <Label htmlFor="trip-notes">Notas</Label>
      <textarea id="trip-notes" rows={2} value={notes} disabled={patch.isPending} onChange={(e) => setNotes(e.target.value)} className={cn(fieldClass, 'h-auto py-2')} />
      {tooLong && (
        <p role="alert" className="text-xs text-red-400">
          Máximo {LIMITS.notes} caracteres.
        </p>
      )}
      {patch.isError && (
        <p role="alert" className="text-xs text-red-400">
          {errorText(patch.error)}
        </p>
      )}
      <Button type="submit" size="sm" variant="outline" disabled={patch.isPending || tooLong || unchanged}>
        {patch.isPending && <Spinner />}
        Guardar notas
      </Button>
    </form>
  )
}

/** Progress props of the planner for an open trip: a map by stop id when available, the unavailable flag otherwise */
function progressProps(trip: Trip) {
  const p = trip.stopProgress
  if (!p || !p.available) return { progressUnavailable: true }
  return { progress: new Map(p.stops.map((e) => [e.stopId, e] as const)) }
}

function PlannedStops({ trip }: { trip: Trip }) {
  const geofences = useGeofences()
  const add = useAddStop(trip.id)
  const remove = useRemoveStop(trip.id)
  const reorder = useReorderStops(trip.id)
  const stops = [...trip.stops].sort((a, b) => a.position - b.position)
  const failed = add.error ?? remove.error ?? reorder.error
  return (
    <div className="space-y-2">
      <StopPlanner
        stops={stops.map((s) => ({ key: s.id, name: s.name, supported: s.shape !== null }))}
        geofences={geofences.data?.geofences}
        geofencesError={geofences.isError ? errorText(geofences.error) : null}
        canEdit
        busy={add.isPending || remove.isPending || reorder.isPending}
        takenIds={stops.map((s) => s.geofenceId)}
        onAdd={(gid) => add.mutate(gid)}
        onMove={(from, to) => reorder.mutate(moveItem(stops, from, to).map((s) => s.id))}
        onRemove={(i) => remove.mutate(stops[i]!.id)}
        {...progressProps(trip)}
      />
      {failed && (
        <p role="alert" className="text-xs text-red-400">
          {errorText(failed)}
        </p>
      )}
    </div>
  )
}

/** A trip: header, stops and remitos. Open trips are editable by writers; closed trips are frozen evidence read from the snapshot. */
export function TripDetail({ trip, readonly, initialClosing = false }: { trip: Trip; readonly: boolean; initialClosing?: boolean }) {
  const [closing, setClosing] = useState(initialClosing)
  const unit = useLive((s) => s.units[trip.deviceId]?.name) ?? `Unidad ${trip.deviceId}`
  const canEdit = canEditTrip(trip, readonly)
  const isClosed = trip.closedAt !== null
  return (
    <div className="space-y-5">
      <header className="space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h1 className="truncate text-lg font-semibold">{unit}</h1>
            <p className="text-xs text-muted">
              Inicio {when(trip.startedAt)}
              {trip.closedAt ? ` · Fin ${when(trip.closedAt)}` : ''}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {isClosed && (
              <Link to={`/trips/${trip.id}/report`} className="text-xs text-brand hover:underline">
                Reporte
              </Link>
            )}
            <Badge meta={tripVerdictMeta(trip.verdict)} />
          </div>
        </div>
        {canEdit ? <NotesEditor trip={trip} /> : trip.notes && <p className="text-sm text-muted">{trip.notes}</p>}
      </header>

      <section className="space-y-2" aria-labelledby="trip-stops">
        <h2 id="trip-stops" className="text-sm font-semibold">
          Paradas
        </h2>
        {isClosed ? (
          <ClosedStops view={readStops(trip.snapshot, trip.snapshotVersion)} remitos={trip.remitos} />
        ) : canEdit ? (
          <PlannedStops trip={trip} />
        ) : (
          <StopPlanner
            stops={[...trip.stops].sort((a, b) => a.position - b.position).map((s) => ({ key: s.id, name: s.name, supported: s.shape !== null }))}
            geofences={undefined}
            canEdit={false}
            busy={false}
            onAdd={() => {}}
            onMove={() => {}}
            onRemove={() => {}}
            {...progressProps(trip)}
          />
        )}
      </section>

      <RemitosSection trip={trip} canEdit={canEdit} />

      {canEdit && (
        <div className="flex justify-end">
          <Button onClick={() => setClosing(true)}>Cerrar viaje</Button>
        </div>
      )}
      {closeDialogOpen(canEdit, closing) && <CloseDialog trip={trip} onClose={() => setClosing(false)} />}
    </div>
  )
}
