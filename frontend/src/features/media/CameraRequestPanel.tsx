import { Camera, Video } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { DURATIONS, isPending, MINUTES_AGO, videoStart, videoWait } from './cameraForm'
import { failureText, type CameraKind, type CameraRequest, type CameraSide } from './cameraService'
import type { useUnitCamera } from './useUnitCamera'

const SIDE: Record<CameraSide, string> = { front: 'Delantera', rear: 'Trasera' }
const FIELD = 'h-9 w-full rounded-lg border border-line bg-elevated px-2 text-sm text-fg'

/** Botones para pedirle a la cámara una foto del momento o un video ya grabado */
export function CameraRequestPanel({ camera, send }: ReturnType<typeof useUnitCamera>) {
  const [open, setOpen] = useState<CameraKind | null>(null)
  if (!camera || (camera.photo.length === 0 && camera.video.length === 0)) return null

  const pending = isPending(camera.request) || send.isPending
  const toggle = (kind: CameraKind) => {
    send.reset()
    setOpen(open === kind ? null : kind)
  }

  return (
    <div className="space-y-2.5 rounded-xl border border-line bg-elevated p-3">
      <div className="flex gap-2">
        {camera.photo.length > 0 && (
          <Button variant="outline" size="sm" className="flex-1" disabled={pending} aria-expanded={open === 'photo'} onClick={() => toggle('photo')}>
            <Camera />
            Pedir foto
          </Button>
        )}
        {camera.video.length > 0 && (
          <Button variant="outline" size="sm" className="flex-1" disabled={pending} aria-expanded={open === 'video'} onClick={() => toggle('video')}>
            <Video />
            Pedir video
          </Button>
        )}
      </div>

      {open && !pending && (
        <RequestForm
          key={open}
          kind={open}
          sides={camera[open]}
          onSubmit={(order) => send.mutate(order, { onSuccess: () => setOpen(null) })}
        />
      )}

      {send.isError ? (
        <p role="alert" className="text-xs text-red-400">
          {send.error.message}
        </p>
      ) : (
        camera.request && !open && <RequestStatus request={camera.request} />
      )}
    </div>
  )
}

function RequestForm({
  kind,
  sides,
  onSubmit,
}: {
  kind: CameraKind
  sides: CameraSide[]
  onSubmit: (order: { kind: CameraKind; cameras: CameraSide[]; from?: number; duration?: number }) => void
}) {
  // Con las dos cámaras, la foto puede pedirse junta; el video va de a uno
  const options = [
    ...sides.map((s) => ({ value: s as string, label: SIDE[s], cameras: [s] })),
    ...(kind === 'photo' && sides.length > 1 ? [{ value: 'both', label: 'Las dos', cameras: sides }] : []),
  ]
  const [side, setSide] = useState(options[0].value)
  const [moment, setMoment] = useState(String(MINUTES_AGO[0]))
  const [custom, setCustom] = useState('')
  const [duration, setDuration] = useState(DURATIONS[0])
  const [invalid, setInvalid] = useState(false)

  const submit = () => {
    const { cameras } = options.find((o) => o.value === side) ?? options[0]
    if (kind === 'photo') return onSubmit({ kind, cameras })
    const from = videoStart(moment, custom)
    setInvalid(from === null)
    if (from !== null) onSubmit({ kind, cameras, from, duration })
  }

  return (
    <form
      className="space-y-2.5"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      {options.length > 1 ? (
        <Field label="Cámara">
          <select className={FIELD} value={side} onChange={(e) => setSide(e.target.value)}>
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </Field>
      ) : (
        <p className="text-xs text-muted">Cámara {options[0].label.toLowerCase()}</p>
      )}

      {kind === 'video' && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Desde">
              <select className={FIELD} value={moment} onChange={(e) => setMoment(e.target.value)}>
                {MINUTES_AGO.map((m) => (
                  <option key={m} value={m}>
                    {m < 60 ? `Hace ${m} min` : 'Hace 1 hora'}
                  </option>
                ))}
                <option value="custom">Elegir hora…</option>
              </select>
            </Field>
            <Field label="Duración">
              <select className={FIELD} value={duration} onChange={(e) => setDuration(Number(e.target.value))}>
                {DURATIONS.map((d) => (
                  <option key={d} value={d}>
                    {d} segundos
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {moment === 'custom' && (
            <Field label="Fecha y hora (hasta 40 horas atrás)">
              <input
                type="datetime-local"
                className={cn(FIELD, invalid && 'border-red-400')}
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
                required
              />
            </Field>
          )}
          <p className="text-[11px] text-faint">Puede tardar {videoWait(duration)} en llegar, según la señal de la unidad.</p>
        </>
      )}

      <Button type="submit" size="sm" className="w-full">
        {kind === 'photo' ? 'Sacar foto' : 'Pedir video'}
      </Button>
    </form>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block space-y-1 text-xs text-muted">
      <span>{label}</span>
      {children}
    </label>
  )
}

function RequestStatus({ request }: { request: CameraRequest }) {
  const what = request.kind === 'photo' ? (request.cameras.length > 1 ? 'Las fotos' : 'La foto') : 'El video'
  if (request.state === 'failed') {
    return (
      <p role="status" className="text-xs text-red-400">
        {failureText(request.failure)}
      </p>
    )
  }
  if (request.state === 'done') {
    return (
      <p role="status" className="text-xs text-muted">
        {what} ya {request.cameras.length > 1 ? 'están' : 'está'} en la galería.
      </p>
    )
  }
  return (
    <p role="status" className="flex items-center gap-2 text-xs text-muted">
      <Spinner className="size-3.5" />
      {request.state === 'waiting'
        ? 'Pedido enviado, esperando a la cámara…'
        : request.kind === 'video'
          ? `Recibiendo el video, puede tardar ${videoWait(request.duration ?? 5)}…`
          : 'Recibiendo la foto…'}
    </p>
  )
}
