import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router'
import { api } from '@/api'
import { Collapsible } from '@/components/Collapsible'
import { Spinner } from '@/components/Spinner'
import { errorText } from '@/lib/errors'
import { eventLabel, formatAgo, formatDateTime } from '@/lib/format'
import { historyUrl, lastEvents, windowAt } from './recentEvents'

function RecentEvents({ unitId }: { unitId: number }) {
  // La ventana se fija al abrir (minuto redondeado) para que la query key sea estable
  const [{ from, to }] = useState(() => windowAt(new Date()))
  const { data, isPending, error } = useQuery({
    queryKey: ['events', unitId, from.toISOString()],
    queryFn: () => api.getEvents(unitId, from, windowAt(new Date()).to),
    staleTime: 30_000,
    refetchInterval: 60_000,
  })

  if (isPending && !error) return <Spinner />
  if (error) return <p role="alert" className="text-sm text-red-400">{errorText(error)}</p>
  const events = lastEvents(data ?? [], { limit: 10, exclude: ['media', 'commandResult'] })
  if (events.length === 0) return <p className="text-sm text-muted">Sin eventos en las últimas 24 horas.</p>

  return (
    <div className="space-y-2">
      <ul className="divide-y divide-line">
        {events.map((e) => (
          <li key={e.id} title={formatDateTime(e.time)} className="flex items-center justify-between gap-3 py-1.5 text-sm">
            <span className="min-w-0 truncate">{eventLabel(e.type, e.attributes)}</span>
            <span className="shrink-0 text-xs text-muted">{formatAgo(e.time)}</span>
          </li>
        ))}
      </ul>
      <Link to={historyUrl(unitId, from, to)} className="text-sm text-brand hover:underline">
        Ver todo
      </Link>
    </div>
  )
}

/** Últimos eventos de la unidad (24 h); consulta solo mientras está abierto */
export function UnitEventsSection({ unitId }: { unitId: number }) {
  return <Collapsible title="Últimos eventos">{() => <RecentEvents unitId={unitId} />}</Collapsible>
}
