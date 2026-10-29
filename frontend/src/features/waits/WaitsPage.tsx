import { Info } from 'lucide-react'
import { Link, useSearchParams } from 'react-router'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/input'
import { useSession } from '@/features/auth/hooks'
import { useNow } from '@/features/live/useLiveConnection'
import { Empty } from '@/features/reports/ui'
import { dayjs } from '@/lib/format'
import { errorText } from '@/lib/errors'
import { cn } from '@/lib/utils'
import { useLiveWaits } from './hooks'
import { exitedText, filterLive, formatWait, geofenceOptions, isOver, parseGeofence, progress, progressText, serverNow, waitMs } from './liveView'
import type { LiveWait } from './service'

/** How often the minutes advance on screen between polls */
const TICK_MS = 10_000

/** "Esperando": the units waiting in a controlled geofence now, plus the ones that just left */
export function WaitsPage() {
  const q = useLiveWaits()
  const isAdmin = useSession().data?.admin === true
  const tick = useNow(TICK_MS)
  const [params, setParams] = useSearchParams()

  const over = params.get('over') === '1'
  const geofence = parseGeofence(params.get('geofence'))
  // Filters live in the URL so the shell indicator can link to the filtered list
  const setFilter = (key: 'over' | 'geofence', value: string) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p)
        if (value) next.set(key, value)
        else next.delete(key)
        return next
      },
      { replace: true },
    )

  // The server's clock, advanced by what has passed here since the answer arrived: the minutes tick, nothing else is recomputed
  const now = q.data ? (serverNow(q.data.asOf, q.dataUpdatedAt, tick) ?? tick) : tick
  const items = q.data?.items ?? []
  const filtered = q.data ? filterLive(items, { over, geofence }, now) : []
  const options = geofenceOptions(items)
  const filtering = over || geofence !== ''
  // One live region, always mounted: it announces only when the counts change (a region that appears with the data would not)
  const summary = q.data
    ? `${q.data.counts.waiting === 1 ? '1 unidad esperando' : `${q.data.counts.waiting} unidades esperando`}${
        q.data.counts.exceeded > 0 ? ` · ${q.data.counts.exceeded} pasada${q.data.counts.exceeded === 1 ? '' : 's'} del límite` : ''
      }`
    : ''
  const clear = () => setParams({}, { replace: true })

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
        <div>
          <h1 className="text-lg font-semibold">Esperando</h1>
          <p className="text-xs text-muted">Unidades que esperan en una geocerca controlada, de la que más espera a la que menos.</p>
        </div>

        <p className="sr-only" role="status" aria-live="polite">
          {summary}
        </p>

        {q.data && !q.data.detector.enabled && isAdmin && (
          <div role="note" className="flex items-start gap-2 rounded-xl border border-line bg-elevated px-3 py-2 text-xs text-muted">
            <Info className="mt-px size-4 shrink-0" />
            <span>La detección está desactivada. Revisá la configuración del servicio cas-wait.</span>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-pressed={over}
            onClick={() => setFilter('over', over ? '' : '1')}
            className={cn(
              'rounded-full border px-3 py-1.5 text-xs font-medium transition-colors max-sm:min-h-9',
              over ? 'border-red-400/50 bg-red-400/15 text-red-300' : 'border-line text-muted hover:border-line-strong hover:text-fg',
            )}
          >
            Pasadas del límite
          </button>
          {options.length > 0 && (
            <Select aria-label="Geocerca" value={geofence} onChange={(e) => setFilter('geofence', e.target.value)} className="w-auto basis-44">
              <option value="">Todas las geocercas</option>
              {options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          )}
        </div>

        {q.isPending ? (
          <div className="flex justify-center p-8" role="status" aria-label="Cargando esperas">
            <Spinner />
          </div>
        ) : !q.data ? (
          <Empty>
            <div role="alert" className="space-y-3">
              <p>{errorText(q.error)}</p>
              <Button variant="outline" size="sm" onClick={() => void q.refetch()} disabled={q.isFetching}>
                Reintentar
              </Button>
            </div>
          </Empty>
        ) : (
          <>
            {/* A failed refresh keeps the rows on screen: stale data beats an empty page */}
            {q.isError && (
              <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs text-amber-200">
                <span>No se pudo actualizar.</span>
                <button type="button" className="font-medium text-brand hover:underline disabled:opacity-50" disabled={q.isFetching} onClick={() => void q.refetch()}>
                  Reintentar
                </button>
              </div>
            )}
            <p className="text-xs text-muted">{summary}</p>
            {items.length === 0 ? (
              <Empty>No hay unidades esperando ahora.</Empty>
            ) : filtered.length === 0 ? (
              <Empty>
                <div className="space-y-3">
                  <p>Ninguna espera coincide con los filtros.</p>
                  {filtering && (
                    <Button variant="outline" size="sm" onClick={clear}>
                      Limpiar filtros
                    </Button>
                  )}
                </div>
              </Empty>
            ) : (
              <ul className="space-y-2">
                {filtered.map((w) => (
                  <Row key={w.id} wait={w} now={now} />
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  )
}

type Tone = 'wait' | 'over' | 'operation' | 'closed'
const TONES: Record<Tone, { label: string; color: string }> = {
  wait: { label: 'Esperando', color: '#fbbf24' },
  over: { label: 'Pasada del límite', color: '#f87171' },
  operation: { label: 'En operación', color: '#34d399' },
  closed: { label: 'Salió', color: '#8b98ab' },
}

function toneOf(w: LiveWait, now: number): Tone {
  if (w.status === 'closed') return 'closed'
  if (w.phase === 'operation') return 'operation'
  return isOver(w, now) ? 'over' : 'wait'
}

function Row({ wait: w, now }: { wait: LiveWait; now: number }) {
  const tone = toneOf(w, now)
  const { label, color } = TONES[tone]
  const closed = w.status === 'closed'
  const ms = waitMs(w, now)
  // An exceeded wait that is already in operation or closed keeps a red mark, but its bar is no longer a countdown
  const bar = closed || w.phase === 'operation' ? null : progress(w, now)
  return (
    <li
      className={cn('glass space-y-2 rounded-2xl p-3 sm:p-4', closed && 'opacity-70')}
      data-wait-status={w.status}
      data-wait-tone={tone}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-44">
          <Link to={`/units/${w.deviceId}`} className="block truncate text-sm font-medium hover:text-brand hover:underline">
            {w.deviceName}
          </Link>
          <div className="truncate text-xs text-muted">
            {w.geofenceName} · Entró {dayjs(w.startedAt).format('DD/MM HH:mm')}
          </div>
        </div>
        <span
          className="inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-medium"
          style={{
            color,
            borderColor: `color-mix(in srgb, ${color} 35%, transparent)`,
            backgroundColor: `color-mix(in srgb, ${color} 12%, transparent)`,
          }}
        >
          {label}
        </span>
      </div>

      <p className="text-xs text-muted">
        <span className="data text-sm font-semibold text-fg">{formatWait(ms)}</span> de espera · límite {formatWait(w.thresholdMin * 60_000)}
        {w.exceeded && tone !== 'over' && <span className="text-red-300"> · Superó el límite</span>}
      </p>

      {bar !== null && (
        <div
          role="progressbar"
          aria-label="Espera sobre el límite"
          aria-valuemin={0}
          aria-valuemax={w.thresholdMin}
          aria-valuenow={Math.min(w.thresholdMin, Math.floor(ms / 60_000))}
          aria-valuetext={progressText(w, now)}
          className="h-1.5 overflow-hidden rounded-full bg-line"
        >
          <div className="h-full rounded-full" style={{ width: `${Math.round(bar * 100)}%`, backgroundColor: color }} />
        </div>
      )}

      {(closed || w.noSignal || w.lowConfidence) && (
        <ul className="flex flex-wrap gap-1.5 text-[11px] text-muted">
          {closed && <li className="rounded-full border border-line px-2 py-0.5">{exitedText(w.endedAt, now)}</li>}
          {w.noSignal && <li className="rounded-full border border-amber-400/30 px-2 py-0.5 text-amber-200">Sin señal</li>}
          {w.lowConfidence && <li className="rounded-full border border-line px-2 py-0.5">Hora de entrada aproximada</li>}
        </ul>
      )}
    </li>
  )
}
