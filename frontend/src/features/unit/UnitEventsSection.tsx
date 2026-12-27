import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { api } from '@/api'
import { Collapsible } from '@/components/Collapsible'
import { Spinner } from '@/components/Spinner'
import { errorText } from '@/lib/errors'
import { useGroups } from '@/features/live/useCatalog'
import { eventLabel, formatAgo, formatDateTime } from '@/lib/format'
import { idleMinutesFor } from '@/lib/idle'
import { useLive } from '@/stores/live'
import { lastEvents, windowAt } from './recentEvents'

function RecentEvents({ unitId }: { unitId: number }) {
  // La ventana se fija al abrir (minuto redondeado) para que la query key sea estable
  const [{ from }] = useState(() => windowAt(new Date()))
  const groupId = useLive((s) => s.units[unitId]?.groupId)
  const idleMinutes = idleMinutesFor(groupId, useGroups().data)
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

  // El enlace "Ver todo" vuelve cuando exista un listado de eventos (el historial no los lista)
  return (
    <ul className="divide-y divide-line">
      {events.map((e) => (
        <li key={e.id} title={formatDateTime(e.time)} className="flex items-center justify-between gap-3 py-1.5 text-sm">
          <span className="min-w-0 truncate">{eventLabel(e.type, e.attributes, { idleMinutes })}</span>
          <span className="shrink-0 text-xs text-muted">{formatAgo(e.time)}</span>
        </li>
      ))}
    </ul>
  )
}

/** Últimos eventos de la unidad (24 h); consulta solo mientras está abierto */
export function UnitEventsSection({ unitId }: { unitId: number }) {
  return <Collapsible title="Últimos eventos">{() => <RecentEvents unitId={unitId} />}</Collapsible>
}
