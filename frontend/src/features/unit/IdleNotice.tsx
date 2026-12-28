import { useQuery } from '@tanstack/react-query'
import { Timer } from 'lucide-react'
import { api, type Position, type Unit } from '@/api'
import { useGroups } from '@/features/live/useCatalog'
import { formatDateTime, formatDuration } from '@/lib/format'
import { findIdleStart, idleMinutesFor } from '@/lib/idle'
import { STATE_META } from '@/lib/status'

const OVER_LIMIT_COLOR = '#ef4444'

/**
 * Ralentí en curso y desde cuándo. Se monta solo mientras la unidad está en ralentí; el tiempo se cuenta hasta el
 * último dato recibido, así un equipo que reporta atrasado no suma minutos que no informó.
 */
export function IdleNotice({ unit, position }: { unit: Unit; position: Position }) {
  const lastFixMs = Date.parse(position.time)
  const limit = idleMinutesFor(unit.groupId, useGroups().data)
  const { data } = useQuery({
    queryKey: ['current-idle', unit.id],
    queryFn: () => findIdleStart(lastFixMs, (from) => api.getRoute(unit.id, from, new Date())),
    refetchInterval: 60_000,
    // Sin caché entre un ralentí y el siguiente: el inicio anterior ya no vale
    staleTime: 0,
    gcTime: 0,
  })

  const ms = data ? Math.max(0, lastFixMs - data.startMs) : null
  const over = ms !== null && limit !== undefined && ms >= limit * 60_000
  const color = over ? OVER_LIMIT_COLOR : STATE_META.idle.color
  return (
    <div
      className="mt-3 flex items-center gap-2 rounded-xl border px-3 py-2 text-sm"
      style={{
        color,
        borderColor: `color-mix(in srgb, ${color} 35%, transparent)`,
        backgroundColor: `color-mix(in srgb, ${color} 12%, transparent)`,
      }}
      title={data ? `Desde ${formatDateTime(new Date(data.startMs).toISOString())}, hasta el último dato recibido` : undefined}
    >
      <Timer className="size-4 shrink-0" />
      <div className="min-w-0 leading-tight">
        <div className="font-semibold">
          Ralentí activado
          {ms !== null && ` · ${ms < 60_000 ? 'hace menos de 1 min' : `hace ${data?.open ? 'más de ' : ''}${formatDuration(ms)}`}`}
        </div>
        {over && <div className="mt-0.5 text-xs">Superó el límite de {limit} min del grupo</div>}
      </div>
    </div>
  )
}
