import { Badge } from './Badge'
import { stopStateText, visitText } from './progress'
import type { StopProgressEntry } from './service'
import type { Tone } from '@/features/documents/status'

const TONE: Record<StopProgressEntry['status'], Tone> = { pending: 'neutral', inside: 'warn', completed: 'ok' }

/** Live state of one planned stop of an open trip: Pendiente, En la parada (desde HH:mm) or Terminada (HH:mm - HH:mm) */
export function StopProgressBadge({ entry }: { entry: StopProgressEntry }) {
  return <Badge meta={{ label: stopStateText(entry), tone: TONE[entry.status] }} />
}

/** Later visits to a stop, for the record only: they never produce emails */
export function ExtraVisits({ visits }: { visits: StopProgressEntry['extraVisits'] }) {
  if (visits.length === 0) return null
  return (
    <div className="mt-1 text-xs text-muted">
      <span className="text-faint">Otras visitas: </span>
      {visits.map(visitText).join(' · ')}
    </div>
  )
}
