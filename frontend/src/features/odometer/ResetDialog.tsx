import { X } from 'lucide-react'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { ApiError } from '@/api'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Input, Label } from '@/components/ui/input'
import { useResetMeter } from './hooks'
import { formatKmOrDash, NOTE_MAX, type MeterDisplay } from './partial'
import type { Meter } from './service'

interface Props {
  unitName: string
  meter: Meter
  display: MeterDisplay
  onClose: () => void
}

/** Confirms the reset and saves the current partial as a trip, with an optional note */
export function ResetDialog({ unitName, meter, display, onClose }: Props) {
  const [note, setNote] = useState('')
  const reset = useResetMeter(meter.deviceId)

  const submit = () =>
    reset.mutate({ expectedBaselineAt: meter.baselineAt, note }, { onSuccess: onClose })

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex animate-fade-in items-end justify-center bg-black/60 p-3 backdrop-blur-sm sm:items-center"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="Poner a cero el parcial"
        className="glass w-full max-w-md space-y-4 rounded-2xl p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">Poner a cero el parcial</h2>
            <p className="mt-1 text-xs text-muted">
              Se guarda el viaje de {unitName} y el parcial vuelve a empezar desde ahora.
            </p>
          </div>
          <Button variant="ghost" size="icon-sm" onClick={onClose} title="Cerrar">
            <X />
          </Button>
        </header>

        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <div className="rounded-xl border border-line bg-elevated p-3">
            <div className="eyebrow">Se guarda como viaje</div>
            <div className="data text-2xl font-semibold tracking-tight">{formatKmOrDash(display.partial)}</div>
            <div className="data text-[11px] text-faint">{display.since}</div>
            {display.mismatch && (
              <p className="mt-2 text-xs text-amber-400">
                La fuente del odómetro cambió: el viaje se guarda sin kilómetros.
              </p>
            )}
            {display.clamped && (
              <p className="mt-2 text-xs text-amber-400">El odómetro retrocedió: el viaje se guarda como 0 km.</p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="trip-note">Nota (opcional)</Label>
            <Input
              id="trip-note"
              value={note}
              maxLength={NOTE_MAX}
              placeholder="Ej.: entrega a Rosario"
              onChange={(e) => setNote(e.target.value)}
              autoFocus
            />
            <p className="data text-right text-[11px] text-faint">
              {note.length}/{NOTE_MAX}
            </p>
          </div>
          {reset.isError && <p className="text-xs text-red-400">{errorText(reset.error)}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" disabled={reset.isPending || display.noPosition}>
              {reset.isPending && <Spinner />}
              Poner a cero
            </Button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  )
}

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : 'No se pudo poner a cero, probá de nuevo')
