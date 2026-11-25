import { Badge } from './Badge'
import { arrivalText, departureText, dwellText, stopTempText } from './format'
import type { Remito } from './service'
import { LEGACY_STOPS_TEXT, PARTIAL_STOPS_TEXT, type StopSnapshot, type StopsView } from './snapshot'
import { OUT_OF_SEQUENCE_LABEL, stopStatusMeta } from './status'

const visits = (n: number) => `${n} ${n === 1 ? 'visita' : 'visitas'}`

function ClosedStop({ stop, remitos }: { stop: StopSnapshot; remitos: readonly Remito[] }) {
  const linked = stop.linkedRemitoIds.map((id) => remitos.find((r) => r.id === id)?.number ?? `#${id}`)
  const seen = stop.status === 'visited'
  return (
    <li className="space-y-1.5 rounded-xl border border-line bg-elevated p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="data w-5 shrink-0 text-center text-xs text-muted">{stop.position + 1}</span>
        <span className="min-w-0 flex-1 truncate text-sm font-medium" title={stop.name}>
          {stop.name}
        </span>
        {stop.outOfSequence && <Badge meta={{ label: OUT_OF_SEQUENCE_LABEL, tone: 'warn' }} />}
        <Badge meta={stopStatusMeta(stop.status)} />
      </div>
      {seen && (
        <dl className="grid gap-x-4 gap-y-0.5 text-xs text-muted sm:grid-cols-2">
          <div>
            <dt className="inline text-faint">Llegada: </dt>
            <dd className="inline">{arrivalText(stop.firstArrival, stop.arrivalClipped)}</dd>
          </div>
          <div>
            <dt className="inline text-faint">Salida: </dt>
            <dd className="inline">{departureText(stop.lastDeparture, stop.departureClipped)}</dd>
          </div>
          <div>
            <dt className="inline text-faint">Permanencia: </dt>
            <dd className="inline">
              {dwellText(stop.totalDwellMinutes)} · {visits(stop.visitCount)}
            </dd>
          </div>
        </dl>
      )}
      <p className="text-xs text-muted">
        <span className="text-faint">Temperatura: </span>
        {stopTempText(stop.temp)}
      </p>
      {linked.length > 0 && (
        <p className="text-xs text-muted">
          <span className="text-faint">Remitos: </span>
          {linked.join(', ')}
        </p>
      )}
    </li>
  )
}

/** Stop results of a closed trip, read from the frozen snapshot only */
export function ClosedStops({ view, remitos }: { view: StopsView; remitos: readonly Remito[] }) {
  if (view.legacy) return <p className="text-xs text-faint">{LEGACY_STOPS_TEXT}</p>
  const items = view.section.items
  return (
    <div className="space-y-2">
      {view.partial && (
        <p role="status" className="rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs text-amber-200">
          {PARTIAL_STOPS_TEXT}
        </p>
      )}
      {items.length === 0 ? (
        !view.partial && <p className="text-xs text-faint">Este viaje no tenía paradas planificadas.</p>
      ) : (
        <ol className="space-y-1.5">
          {items.map((s) => (
            <ClosedStop key={s.stopId} stop={s} remitos={remitos} />
          ))}
        </ol>
      )}
    </div>
  )
}
