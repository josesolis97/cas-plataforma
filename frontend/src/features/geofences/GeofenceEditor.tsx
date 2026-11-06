import { ArrowLeft, Circle, Eraser, Pentagon, Route, Save, Trash2, Undo2 } from 'lucide-react'
import { useState, type FormEvent, type ReactNode } from 'react'
import type { Geofence, GeofenceArea, GeofenceShape, LngLat } from '@/api'
import { GEOFENCE_DEFAULT_COLOR } from '@/components/map/geofences'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Input, Label } from '@/components/ui/input'
import { errorText } from '@/lib/errors'
import { isAreaComplete } from '@/lib/geo'
import { cn } from '@/lib/utils'
import { AddressSearch } from './AddressSearch'
import { applyAddressToDraft, changeDraftShape, draftInput, GEOFENCE_COLORS, type GeofenceDraft } from './draft'
import { parseThreshold, saveStep, shapeBlock, type SaveStep } from '@/features/waits/geofenceConfig'
import { useGeofenceWaitConfigs, useSaveGeofenceWait } from '@/features/waits/hooks'
import type { GeofenceWaitInput } from '@/features/waits/service'
import { WaitControl } from '@/features/waits/WaitControl'
import { useDeleteGeofence, useSaveGeofence } from './hooks'

const SHAPES: { shape: GeofenceShape; label: string; Icon: typeof Circle }[] = [
  { shape: 'polygon', label: 'Polígono', Icon: Pentagon },
  { shape: 'circle', label: 'Círculo', Icon: Circle },
  { shape: 'line', label: 'Ruta', Icon: Route },
]

interface Props {
  draft: GeofenceDraft
  onChange: (draft: GeofenceDraft) => void
  /** Se eligió una dirección (el mapa vuela hasta ahí con el pin del borrador) */
  onPlace?: () => void
  onClose: () => void
  onSaved: (geofence: Geofence) => void
}

const pointCount = (area: GeofenceArea | null) =>
  !area ? 0 : area.shape === 'polygon' ? area.rings[0].length : area.shape === 'line' ? area.path.length : 0

function instructions(shape: GeofenceShape, area: GeofenceArea | null) {
  if (shape === 'circle') {
    return area
      ? 'Arrastrá el centro para mover el círculo y el punto del borde para cambiar el radio.'
      : 'Hacé clic en el mapa para ubicar el centro del círculo.'
  }
  const min = shape === 'polygon' ? 3 : 2
  const n = pointCount(area)
  if (n < min) return `Hacé clic en el mapa para agregar puntos (mínimo ${min}). Llevás ${n}.`
  return 'Clic en el mapa para agregar puntos. Arrastrá un punto para moverlo o hacé doble clic para borrarlo; arrastrá los puntos chicos para sumar uno en el medio.'
}

export function GeofenceEditor({ draft, onChange, onPlace, onClose, onSaved }: Props) {
  const save = useSaveGeofence()
  const remove = useDeleteGeofence()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const configs = useGeofenceWaitConfigs()
  const saveWait = useSaveGeofenceWait()
  // Wait control edits; undefined = untouched, so the stored value shows until the user changes it
  const [waitEdit, setWaitEdit] = useState<{ controlled?: boolean; threshold?: string }>({})
  const [thresholdError, setThresholdError] = useState<string | null>(null)
  // Traccar was saved but the wait service was not: kept so a retry does not create the geofence twice
  const [saved, setSaved] = useState<{ geofence: Geofence; message: string } | null>(null)
  const set = (patch: Partial<GeofenceDraft>) => onChange({ ...draft, ...patch })
  const { area, shape } = draft
  const color = draft.color ?? GEOFENCE_DEFAULT_COLOR
  const busy = save.isPending || saveWait.isPending
  const canSave = draft.name.trim() !== '' && isAreaComplete(area) && !busy

  const id = draft.id ?? saved?.geofence.id ?? null
  const stored = configs.data?.items.find((c) => c.geofenceId === id) ?? { controlled: false, thresholdMin: null }
  const blockedText = shapeBlock(shape, area)
  const controlled = waitEdit.controlled ?? stored.controlled
  const threshold = waitEdit.threshold ?? (stored.thresholdMin === null ? '' : String(stored.thresholdMin))
  const step = (): SaveStep =>
    saveStep({ known: configs.isSuccess && configs.data.canEdit, stored, controlled, threshold, blocked: blockedText !== null })

  const changeShape = (next: GeofenceShape) => {
    if (next === shape) return
    if (area && !window.confirm('Al cambiar la forma se borra lo dibujado. ¿Continuar?')) return
    onChange(changeDraftShape(draft, next))
  }

  // Polígonos y rutas: quitar el último punto o empezar de nuevo
  const points: LngLat[] = area && area.shape !== 'circle' ? (area.shape === 'polygon' ? area.rings[0] : area.path) : []
  const setPoints = (next: LngLat[]) => {
    if (!area || area.shape === 'circle') return
    if (next.length === 0) set({ area: null })
    else
      set({
        area: area.shape === 'polygon' ? { ...area, rings: [next, ...area.rings.slice(1)] } : { ...area, path: next },
      })
  }

  const putWait = async (geofence: Geofence, input: GeofenceWaitInput) => {
    try {
      await saveWait.mutateAsync({ geofenceId: geofence.id, input })
      onSaved(geofence)
    } catch (e) {
      setSaved({ geofence, message: errorText(e) })
    }
  }

  // Retry rebuilds the request from the form as it is NOW, not from the failed attempt
  const retry = async () => {
    if (!saved) return
    if (!controlled) return void (await putWait(saved.geofence, { controlled: false }))
    const t = parseThreshold(threshold)
    if (!t.ok) return setThresholdError(t.message)
    setThresholdError(null)
    await putWait(saved.geofence, { controlled: true, thresholdMin: t.value })
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!canSave || !isAreaComplete(area)) return
    const next = step()
    if (next.kind === 'invalid') return setThresholdError(next.message)
    setThresholdError(null)
    setSaved(null)
    let geofence: Geofence
    try {
      // The user's own Traccar session writes the geofence; the wait service only stores the config afterwards
      // After a partial failure of a new geofence, `id` is the one Traccar assigned: save again as an update, never a duplicate
      geofence = await save.mutateAsync({ id, input: draftInput(draft, area) })
    } catch {
      return
    }
    if (next.kind === 'skip') return onSaved(geofence)
    await putWait(geofence, next.input)
  }

  return (
    <form onSubmit={submit} className="flex h-full flex-col">
      <header className="flex items-center gap-2 border-b border-line px-3 py-2.5">
        <Button type="button" variant="ghost" size="icon-sm" onClick={onClose} title="Volver sin guardar">
          <ArrowLeft />
        </Button>
        <h3 className="text-sm font-semibold">{draft.id === null ? 'Nueva geocerca' : 'Editar geocerca'}</h3>
      </header>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
        <AddressSearch
          onSelect={(place) => {
            onChange(applyAddressToDraft(draft, place))
            onPlace?.()
          }}
        />

        <Field label="Forma">
          <div className="grid grid-cols-3 gap-1 rounded-xl border border-line bg-elevated p-1">
            {SHAPES.map(({ shape: s, label, Icon }) => (
              <button
                key={s}
                type="button"
                onClick={() => changeShape(s)}
                className={cn(
                  'flex h-8 items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition-all [&_svg]:size-3.5',
                  s === shape ? 'bg-brand/15 text-brand' : 'text-muted hover:text-fg',
                )}
              >
                <Icon />
                {label}
              </button>
            ))}
          </div>
        </Field>

        <p
          className="rounded-xl border px-3 py-2 text-xs leading-relaxed"
          style={{
            borderColor: `color-mix(in srgb, ${color} 35%, transparent)`,
            backgroundColor: `color-mix(in srgb, ${color} 8%, transparent)`,
          }}
        >
          {instructions(shape, area)}
        </p>

        {area?.shape === 'circle' && (
          <Field label="Radio (m)" htmlFor="gf-radius">
            <Input
              id="gf-radius"
              type="number"
              min={1}
              step={1}
              value={Math.round(area.radiusM)}
              onChange={(e) => {
                const r = Number(e.target.value)
                if (r > 0) set({ area: { ...area, radiusM: r } })
              }}
            />
          </Field>
        )}

        {points.length > 0 && (
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="flex-1"
              onClick={() => setPoints(points.slice(0, -1))}
            >
              <Undo2 />
              Deshacer punto
            </Button>
            <Button type="button" variant="outline" size="sm" className="flex-1" onClick={() => setPoints([])}>
              <Eraser />
              Borrar dibujo
            </Button>
          </div>
        )}

        {shape === 'line' && (
          <Field label="Tolerancia a cada lado (m)" htmlFor="gf-width">
            <Input
              id="gf-width"
              inputMode="decimal"
              placeholder="La del servidor"
              value={draft.lineWidthM}
              onChange={(e) => set({ lineWidthM: e.target.value })}
            />
          </Field>
        )}

        <Field label="Nombre" htmlFor="gf-name">
          <Input
            id="gf-name"
            value={draft.name}
            onChange={(e) => set({ name: e.target.value })}
            placeholder="Depósito central"
            required
            maxLength={128}
          />
        </Field>

        <Field label="Descripción" htmlFor="gf-description">
          <Input
            id="gf-description"
            value={draft.description}
            onChange={(e) => set({ description: e.target.value })}
            placeholder="Opcional"
            maxLength={128}
          />
        </Field>

        <WaitControl
          ready={configs.isSuccess}
          loading={configs.isPending}
          unavailable={configs.isError}
          canEdit={configs.data?.canEdit ?? false}
          blockedText={blockedText}
          controlled={blockedText ? stored.controlled : controlled}
          threshold={threshold}
          thresholdError={thresholdError}
          onControlled={(on) => {
            setThresholdError(null)
            setWaitEdit((w) => ({ ...w, controlled: on }))
          }}
          onThreshold={(text) => {
            setThresholdError(null)
            setWaitEdit((w) => ({ ...w, threshold: text }))
          }}
        />

        <Field label="Color">
          <div className="flex flex-wrap items-center gap-2">
            {GEOFENCE_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => set({ color: c })}
                title={c}
                className={cn(
                  'size-7 rounded-full border-2 transition-transform hover:scale-110',
                  c === color ? 'border-white' : 'border-transparent',
                )}
                style={{ backgroundColor: c }}
              />
            ))}
            <label
              className="relative flex size-7 cursor-pointer items-center justify-center overflow-hidden rounded-full border border-dashed border-line-strong text-[10px] text-muted"
              title="Otro color"
            >
              +
              <input
                type="color"
                value={color}
                onChange={(e) => set({ color: e.target.value })}
                className="absolute inset-0 cursor-pointer opacity-0"
              />
            </label>
          </div>
        </Field>

        {save.isError && <p className="text-xs text-red-400">No se pudo guardar: {save.error.message}</p>}
        {saved && (
          <div role="alert" className="space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-xs">
            <p>
              La geocerca se guardó, pero no se pudo guardar el control de tiempo de espera: {saved.message}
            </p>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void retry()}>
              Reintentar
            </Button>
          </div>
        )}
        {remove.isError && <p className="text-xs text-red-400">No se pudo eliminar: {remove.error.message}</p>}

        {draft.id !== null &&
          (confirmDelete ? (
            <div className="space-y-2 rounded-xl border border-red-500/30 bg-red-500/5 p-3 text-xs">
              <p>
                ¿Eliminar <strong>{draft.name || 'esta geocerca'}</strong>? Se quita también de las unidades que la
                tienen asignada. No se puede deshacer.
              </p>
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  className="flex-1 !bg-red-600 !text-white !shadow-none"
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(draft.id!, { onSuccess: onClose })}
                >
                  {remove.isPending ? <Spinner className="text-current" /> : <Trash2 />}
                  Eliminar
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="flex-1"
                  onClick={() => setConfirmDelete(false)}
                >
                  No
                </Button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="flex items-center gap-1.5 text-xs text-red-400 hover:underline"
            >
              <Trash2 className="size-3.5" />
              Eliminar geocerca
            </button>
          ))}
      </div>

      <footer className="flex gap-2 border-t border-line p-3">
        <Button type="button" variant="outline" className="flex-1" onClick={onClose}>
          Cancelar
        </Button>
        <Button type="submit" className="flex-1" disabled={!canSave}>
          {busy ? <Spinner className="text-current" /> : <Save />}
          Guardar
        </Button>
      </footer>
    </form>
  )
}

function Field({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
    </div>
  )
}
