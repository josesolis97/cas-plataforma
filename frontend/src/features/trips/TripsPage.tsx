import { Plus } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Input, Label } from '@/components/ui/input'
import { useSession } from '@/features/auth/hooks'
import { UnitSelect } from '@/features/live/UnitSelect'
import { Empty } from '@/features/reports/ui'
import { dayjs } from '@/lib/format'
import { errorText } from '@/lib/errors'
import { cn } from '@/lib/utils'
import { Badge } from './Badge'
import { defaultFilter, MAX_RANGE_DAYS, toQuery, validateFilter, type ListFilter } from './filters'
import { useTrips } from './hooks'
import { OpenTripDialog } from './OpenTripDialog'
import type { TripListItem } from './service'
import { rowStopsText } from './progress'
import { tripVerdictMeta } from './status'

export const TRUNCATED_TEXT = 'Hay más viajes de los que se muestran. Acotá el rango de fechas o elegí una unidad.'

/** "Viajes": open and closed trips of every unit the user can see */
export function TripsPage() {
  const session = useSession()
  const [filter, setFilter] = useState<ListFilter>(() => defaultFilter(new Date()))
  const [opening, setOpening] = useState(false)
  const rangeError = validateFilter(filter)
  const q = useTrips(toQuery(filter), rangeError === null)
  const set = (patch: Partial<ListFilter>) => setFilter((f) => ({ ...f, ...patch }))
  const canOpen = !session.data?.readonly

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold">Viajes</h1>
            <p className="text-xs text-muted">Viajes con sus paradas y remitos, de todas tus unidades.</p>
          </div>
          {canOpen && (
            <Button onClick={() => setOpening(true)}>
              <Plus />
              Abrir viaje
            </Button>
          )}
        </div>

        <div className="flex flex-wrap items-end gap-2">
          <div role="group" aria-label="Estado" className="flex gap-1.5">
            {(['open', 'closed'] as const).map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={filter.status === s}
                onClick={() => set({ status: s })}
                className={cn(
                  'rounded-full border px-3 py-1.5 text-xs font-medium transition-colors max-sm:min-h-9',
                  filter.status === s ? 'border-brand/50 bg-brand/15 text-brand' : 'border-line text-muted hover:border-line-strong hover:text-fg',
                )}
              >
                {s === 'open' ? 'Abiertos' : 'Cerrados'}
              </button>
            ))}
          </div>
          <div className="min-w-0 flex-1 basis-48 space-y-1">
            <Label htmlFor="trips-unit">Unidad</Label>
            <UnitSelect id="trips-unit" all value={filter.deviceId === null ? 'all' : String(filter.deviceId)} onChange={(v) => set({ deviceId: v === 'all' ? null : Number(v) })} />
          </div>
          {filter.status === 'closed' && (
            <>
              <div className="space-y-1">
                <Label htmlFor="trips-from">Desde</Label>
                <Input id="trips-from" type="date" value={filter.from} onChange={(e) => set({ from: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="trips-to">Hasta</Label>
                <Input id="trips-to" type="date" value={filter.to} onChange={(e) => set({ to: e.target.value })} />
              </div>
            </>
          )}
        </div>
        {filter.status === 'closed' && <p className="text-[11px] text-faint">Rango máximo: {MAX_RANGE_DAYS} días.</p>}
        {rangeError && (
          <p role="alert" className="text-xs text-red-400">
            {rangeError}
          </p>
        )}

        {rangeError ? null : q.isPending ? (
          <div className="flex justify-center p-8" role="status" aria-label="Cargando viajes">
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
        ) : q.data.trips.length === 0 ? (
          <Empty>No hay viajes para mostrar.</Empty>
        ) : (
          <>
            {q.data.truncated && (
              <p role="status" className="rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs text-amber-200">
                {TRUNCATED_TEXT}
              </p>
            )}
            <ul className="space-y-2">
              {q.data.trips.map((t) => (
                <TripRow key={t.id} trip={t} />
              ))}
            </ul>
          </>
        )}
      </div>
      {opening && <OpenTripDialog onClose={() => setOpening(false)} />}
    </div>
  )
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

export function TripRow({ trip }: { trip: TripListItem }) {
  return (
    <li className="glass flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl p-3 sm:p-4" aria-label={`${trip.deviceName} ${dayjs(trip.startedAt).format('DD/MM/YYYY HH:mm')}`}>
      <div className="min-w-0 flex-1 basis-44">
        <Link to={`/trips/${trip.id}`} className="block truncate text-sm font-medium hover:text-brand hover:underline">
          {trip.deviceName}
        </Link>
        <p className="text-xs text-muted">
          {dayjs(trip.startedAt).format('DD/MM/YYYY HH:mm')} · {rowStopsText(trip)} · {plural(trip.remitoCount, 'remito', 'remitos')}
        </p>
      </div>
      <Badge meta={tripVerdictMeta(trip.verdict)} />
    </li>
  )
}
