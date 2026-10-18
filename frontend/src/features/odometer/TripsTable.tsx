import { Pencil, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { ApiError } from '@/api'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useDeleteTrip, useUpdateTripNote } from './hooks'
import { formatShort, noteLength, NOTE_MAX, tripKm } from './partial'
import type { Trip } from './service'
import { useModal } from '@/lib/useModal'

interface Props {
  trips: Trip[]
  /** Shows the unit of each trip (reports); the unit panel already knows it */
  deviceName?: (deviceId: number) => string
}

/** Saved trips as compact rows: km, period, who saved it and the note. Edit and delete when the user can */
export function TripsTable({ trips, deviceName }: Props) {
  return (
    <ul className="space-y-1.5">
      {trips.map((t) => (
        <TripRow key={t.id} trip={t} deviceName={deviceName} />
      ))}
    </ul>
  )
}

function TripRow({ trip, deviceName }: { trip: Trip; deviceName?: Props['deviceName'] }) {
  const [editing, setEditing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const km = tripKm(trip)
  const meta = [trip.userName, trip.note].filter(Boolean).join(' · ')

  return (
    <li className="rounded-xl border border-line bg-elevated p-2.5">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1 leading-tight">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="data text-sm font-semibold" title={km.text === '—' ? (km.hint ?? undefined) : undefined}>
              {km.text}
            </span>
            {km.hint && <span className="text-[11px] text-faint">{km.hint}</span>}
          </div>
          <div className="data mt-0.5 text-[11px] text-faint">
            {deviceName ? `${deviceName(trip.deviceId)} · ` : ''}
            {formatShort(trip.startedAt)} → {formatShort(trip.endedAt)}
          </div>
        </div>
        {trip.canEdit && !editing && (
          <div className="flex shrink-0 gap-0.5">
            <Button variant="ghost" size="icon-sm" onClick={() => setEditing(true)} title="Editar la nota" aria-label="Editar la nota">
              <Pencil />
            </Button>
            <Button variant="ghost" size="icon-sm" onClick={() => setConfirming(true)} title="Eliminar el viaje" aria-label="Eliminar el viaje">
              <Trash2 />
            </Button>
          </div>
        )}
      </div>
      {editing ? (
        <NoteEditor trip={trip} onDone={() => setEditing(false)} />
      ) : (
        meta && <p className="mt-1 break-words text-xs text-muted">{meta}</p>
      )}
      {confirming && <DeleteConfirm trip={trip} onClose={() => setConfirming(false)} />}
    </li>
  )
}

function NoteEditor({ trip, onDone }: { trip: Trip; onDone: () => void }) {
  const [note, setNote] = useState(trip.note ?? '')
  const update = useUpdateTripNote()
  const save = () =>
    !update.isPending && noteLength(note) <= NOTE_MAX &&
    update.mutate({ id: trip.id, note: note.trim() || null }, { onSuccess: onDone })

  return (
    <form
      className="mt-2 space-y-2"
      onSubmit={(e) => {
        e.preventDefault()
        save()
      }}
    >
      <Input value={note} aria-label="Nota" placeholder="Nota" onChange={(e) => setNote(e.target.value)} autoFocus />
      <p className="data text-right text-[11px] text-faint">
        {noteLength(note)}/{NOTE_MAX}
      </p>
      {update.isError && <p className="text-xs text-red-400">{errorText(update.error, 'No se pudo guardar la nota')}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>
          Cancelar
        </Button>
        <Button type="submit" size="sm" disabled={update.isPending || noteLength(note) > NOTE_MAX}>
          {update.isPending && <Spinner />}
          Guardar
        </Button>
      </div>
    </form>
  )
}

function DeleteConfirm({ trip, onClose }: { trip: Trip; onClose: () => void }) {
  const remove = useDeleteTrip()
  const busy = remove.isPending
  const close = () => {
    if (!busy) onClose()
  }
  const ref = useModal(close, busy)
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex animate-fade-in items-center justify-center bg-black/60 p-3 backdrop-blur-sm"
      onClick={close}
    >
      <div
        ref={ref}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="delete-trip-title"
        aria-describedby="delete-trip-desc"
        className="glass w-full max-w-sm space-y-4 rounded-2xl p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="delete-trip-title" className="text-base font-semibold">Eliminar viaje</h2>
        <p id="delete-trip-desc" className="text-sm text-muted">
          Se elimina el viaje del {formatShort(trip.startedAt)} al {formatShort(trip.endedAt)}. El parcial actual no cambia.
        </p>
        {remove.isError && <p className="text-xs text-red-400">{errorText(remove.error, 'No se pudo eliminar el viaje')}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={close} disabled={busy}>
            Cancelar
          </Button>
          <Button disabled={busy} onClick={() => !busy && remove.mutate(trip.id, { onSuccess: onClose })}>
            {remove.isPending && <Spinner />}
            Eliminar
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

const errorText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback)
