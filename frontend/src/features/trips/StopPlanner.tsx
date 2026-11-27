import { ArrowDown, ArrowUp, TriangleAlert, X } from 'lucide-react'
import { Combobox } from '@/components/Combobox'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/input'
import { MAX_STOPS } from './form'
import { geofenceOptions, UNSUPPORTED_WARNING, type PlannedStop } from './planner'
import type { Geofence, StopProgressEntry } from './service'
import { ExtraVisits, StopProgressBadge } from './StopProgressBadge'

interface Props {
  stops: PlannedStop[]
  /** undefined while loading or failed */
  geofences: Geofence[] | undefined
  geofencesError?: string | null
  /** The user may change the plan (open trip and writer); false renders the list only */
  canEdit: boolean
  busy: boolean
  /** Ids of the geofences already in the plan, to hide them from the picker */
  takenIds?: readonly number[]
  onAdd: (geofenceId: number) => void
  onMove: (from: number, to: number) => void
  onRemove: (index: number) => void
  /** Live progress by stop key (open trips); a stop it does not know yet is shown as pending */
  progress?: ReadonlyMap<number, StopProgressEntry>
  /** Open trip whose progress is not available: the plan is shown and says so once */
  progressUnavailable?: boolean
}

const pendingEntry = (stopId: number): StopProgressEntry => ({
  stopId, status: 'pending', supported: true, arrivalAt: null, arrivalClipped: false, departureAt: null, extraVisits: [],
})

/** Ordered list of planned stops with a geofence picker. Presentational: the parent owns the plan. */
export function StopPlanner({ stops, geofences, geofencesError, canEdit, busy, takenIds = [], onAdd, onMove, onRemove, progress, progressUnavailable = false }: Props) {
  const full = stops.length >= MAX_STOPS
  return (
    <div className="space-y-2">
      {progressUnavailable && stops.length > 0 && <p className="text-xs text-faint">Progreso no disponible</p>}
      {stops.length === 0 ? (
        <p className="text-xs text-faint">Sin paradas planificadas</p>
      ) : (
        <ol className="space-y-1.5">
          {stops.map((s, i) => {
            const state = progress ? (progress.get(s.key) ?? pendingEntry(s.key)) : null
            return (
            <li key={s.key} className="rounded-xl border border-line bg-elevated p-2">
              <div className="flex items-center gap-2">
                <span className="data w-5 shrink-0 text-center text-xs text-muted">{i + 1}</span>
                <span className="min-w-0 flex-1 truncate text-sm font-medium" title={s.name}>
                  {s.name}
                </span>
                {state && <StopProgressBadge entry={state} />}
                {canEdit && (
                  <div className="flex shrink-0 gap-0.5">
                    <Button variant="ghost" size="icon-sm" disabled={busy || i === 0} onClick={() => onMove(i, i - 1)} aria-label={`Subir ${s.name}`} title="Subir">
                      <ArrowUp />
                    </Button>
                    <Button variant="ghost" size="icon-sm" disabled={busy || i === stops.length - 1} onClick={() => onMove(i, i + 1)} aria-label={`Bajar ${s.name}`} title="Bajar">
                      <ArrowDown />
                    </Button>
                    <Button variant="ghost" size="icon-sm" disabled={busy} onClick={() => onRemove(i)} aria-label={`Quitar ${s.name}`} title="Quitar">
                      <X />
                    </Button>
                  </div>
                )}
              </div>
              {!s.supported && (
                <p className="mt-1 flex items-start gap-1.5 text-xs text-amber-200">
                  <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  {UNSUPPORTED_WARNING}
                </p>
              )}
              {state && <ExtraVisits visits={state.extraVisits} />}
            </li>
            )
          })}
        </ol>
      )}
      {canEdit &&
        (geofencesError ? (
          <p role="alert" className="text-xs text-red-400">
            {geofencesError}
          </p>
        ) : full ? (
          <p className="text-xs text-muted">Llegaste al máximo de {MAX_STOPS} paradas.</p>
        ) : (
          <div className="space-y-1.5">
            <Label htmlFor="trip-add-stop">Agregar parada</Label>
            <Combobox
              id="trip-add-stop"
              value=""
              disabled={busy || !geofences}
              onChange={(v) => v && onAdd(Number(v))}
              groups={geofenceOptions(geofences ?? [], takenIds)}
              placeholder={geofences ? 'Elegí una geocerca…' : 'Cargando geocercas…'}
            />
          </div>
        ))}
    </div>
  )
}
