import { Spinner } from '@/components/Spinner'
import { Input, Label } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'

export const WAIT_TOGGLE_LABEL = 'Controlar tiempo de espera'
export const WAIT_THRESHOLD_LABEL = 'Máximo (min)'
export const WAIT_UNAVAILABLE_TEXT = 'El control de tiempo de espera no está disponible ahora. Podés guardar la geocerca igual.'

interface Props {
  /** The service answered; false while loading or when it is down */
  ready: boolean
  loading: boolean
  unavailable: boolean
  /** The caller may change the config */
  canEdit: boolean
  /** Why this geofence cannot be controlled, or null */
  blockedText: string | null
  controlled: boolean
  threshold: string
  thresholdError: string | null
  onControlled: (on: boolean) => void
  onThreshold: (text: string) => void
}

/** Toggle plus threshold of the wait control of one geofence. Presentational: the editor owns the state and the saving. */
export function WaitControl(p: Props) {
  const toggleOff = !p.ready || !p.canEdit || p.blockedText !== null
  return (
    <section className="space-y-2 rounded-xl border border-line p-3" aria-label="Tiempo de espera">
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm font-medium">{WAIT_TOGGLE_LABEL}</span>
        {p.loading ? (
          <Spinner className="size-3.5" />
        ) : (
          <Switch
            checked={p.controlled}
            disabled={toggleOff}
            onChange={() => p.onControlled(!p.controlled)}
            aria-label={WAIT_TOGGLE_LABEL}
            title={p.controlled ? 'Dejar de controlar' : 'Controlar'}
          />
        )}
      </div>
      {p.blockedText && <p className="text-xs text-muted">{p.blockedText}</p>}
      {p.unavailable && (
        <p role="status" className="text-xs text-muted">
          {WAIT_UNAVAILABLE_TEXT}
        </p>
      )}
      {!p.unavailable && !p.loading && (
        <div className="space-y-1.5">
          <Label htmlFor="gf-wait-max">{WAIT_THRESHOLD_LABEL}</Label>
          <Input
            id="gf-wait-max"
            inputMode="numeric"
            placeholder="30"
            value={p.threshold}
            disabled={!p.controlled || toggleOff}
            onChange={(e) => p.onThreshold(e.target.value)}
            aria-invalid={p.thresholdError ? true : undefined}
          />
          {p.thresholdError && (
            <p role="alert" className="text-xs text-red-400">
              {p.thresholdError}
            </p>
          )}
        </div>
      )}
    </section>
  )
}
