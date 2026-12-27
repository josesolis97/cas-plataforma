import { BellRing, TriangleAlert, X } from 'lucide-react'
import { useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { api, type UnitEvent } from '@/api'
import { useGeofences, useGroups } from '@/features/live/useCatalog'
import { MediaThumb } from '@/features/media/MediaThumb'
import { eventLabel, formatTime, isCriticalEvent } from '@/lib/format'
import { idleMinutesFor } from '@/lib/idle'
import { useLive } from '@/stores/live'

const VISIBLE = 3
const TTL_MS = 8000

// Traccar solo envía por WebSocket los eventos que tienen una notificación
// con canal "web" configurada para el usuario.
export function EventToasts() {
  const events = useLive((s) => s.events)
  const clearEvents = useLive((s) => s.clearEvents)
  // En el historial no se avisa nada (tapaba el recorrido). Lo que llega se descarta para que no
  // aparezca todo junto al volver a "En vivo".
  const silenced = useLocation().pathname.startsWith('/history')
  useEffect(() => {
    if (silenced && events.length) clearEvents()
  }, [silenced, events, clearEvents])

  if (silenced) return null
  return (
    <div className="pointer-events-none absolute left-1/2 top-3 z-30 flex w-80 max-w-[calc(100%-1.5rem)] -translate-x-1/2 flex-col gap-2 max-md:top-14">
      {events.slice(0, VISIBLE).map((e) => (
        <Toast key={e.id} event={e} />
      ))}
    </div>
  )
}

function Toast({ event }: { event: UnitEvent }) {
  const unit = useLive((s) => s.units[event.unitId])
  const dismiss = useLive((s) => s.dismissEvent)
  const geofence = useGeofences().data?.find((g) => g.id === event.geofenceId)
  const groups = useGroups().data
  const navigate = useNavigate()
  const critical = isCriticalEvent(event.type)
  const color = critical ? '#ef4444' : 'var(--color-brand)'

  useEffect(() => {
    const t = setTimeout(() => dismiss(event.id), critical ? TTL_MS * 3 : TTL_MS)
    return () => clearTimeout(t)
  }, [event.id, critical, dismiss])

  return (
    <div
      className="glass pointer-events-auto relative flex animate-fade-in items-start gap-3 overflow-hidden rounded-xl p-3 pl-4"
      style={{ boxShadow: `0 0 32px -10px ${color}, 0 18px 40px -12px rgb(0 0 0 / 0.7)` }}
    >
      <span className="absolute inset-y-0 left-0 w-1" style={{ backgroundColor: color }} />
      <div
        className="rounded-lg p-1.5"
        style={{ color, backgroundColor: `color-mix(in srgb, ${color} 15%, transparent)` }}
      >
        {critical ? <TriangleAlert className="size-4" /> : <BellRing className="size-4" />}
      </div>
      <button
        className="min-w-0 flex-1 text-left"
        onClick={() => {
          navigate(`/units/${event.unitId}`)
          dismiss(event.id)
        }}
      >
        <p className="truncate text-sm font-semibold">{unit?.name ?? `Unidad ${event.unitId}`}</p>
        <p className="text-sm text-muted">
          {eventLabel(event.type, event.attributes, { idleMinutes: idleMinutesFor(unit?.groupId, groups) })}
          {geofence && <span className="font-medium text-fg">: {geofence.name}</span>}
        </p>
        <p className="data mt-0.5 text-[11px] text-faint">{formatTime(event.time)}</p>
        {event.media && unit && (
          <MediaThumb
            file={{ ...event.media, url: api.mediaUrl(unit, event.media.file), time: event.time, positionId: event.positionId }}
            className="mt-2 aspect-video w-full rounded-lg border border-line"
          />
        )}
      </button>
      <button className="text-faint hover:text-fg" onClick={() => dismiss(event.id)} title="Cerrar">
        <X className="size-4" />
      </button>
    </div>
  )
}
