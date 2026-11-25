import { ArrowLeft } from 'lucide-react'
import { Link, useParams } from 'react-router'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { useSession } from '@/features/auth/hooks'
import { Empty } from '@/features/reports/ui'
import { errorText } from '@/lib/errors'
import { useTrip } from './hooks'
import { TripDetail } from './TripDetail'

/** Route /trips/:tripId */
export function TripDetailPage() {
  const params = useParams()
  const id = Number(params.tripId)
  const valid = Number.isInteger(id) && id > 0
  const session = useSession()
  const q = useTrip(id, valid)
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
        <Link to="/trips" className="inline-flex items-center gap-1 text-xs text-muted hover:text-fg">
          <ArrowLeft className="size-3.5" />
          Viajes
        </Link>
        {!valid ? (
          <Empty>Este viaje no existe.</Empty>
        ) : q.isPending ? (
          <div className="flex justify-center p-8" role="status" aria-label="Cargando viaje">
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
          <TripDetail trip={q.data.trip} readonly={!q.data.canEdit || (session.data?.readonly ?? true)} />
        )}
      </div>
    </div>
  )
}
