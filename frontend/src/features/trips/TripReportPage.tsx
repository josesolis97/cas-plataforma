import { ArrowLeft, Printer } from 'lucide-react'
import { Link, useParams } from 'react-router'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Empty } from '@/features/reports/ui'
import { errorText } from '@/lib/errors'
import { useLive } from '@/stores/live'
import { useTrip } from './hooks'
import { buildReport } from './report'
import { TripReport } from './TripReport'

/** Route /trips/:tripId/report. The report is built from the stored trip only and printed with the browser. */
export function TripReportPage() {
  const params = useParams()
  const id = Number(params.tripId)
  const valid = Number.isInteger(id) && id > 0
  const q = useTrip(id, valid)
  const deviceId = q.data?.trip.deviceId
  const unit = useLive((s) => (deviceId === undefined ? undefined : s.units[deviceId]?.name))
  const built = q.data ? buildReport(q.data.trip, { unitName: unit ?? `Unidad ${q.data.trip.deviceId}`, now: new Date(q.dataUpdatedAt).toISOString() }) : null
  return (
    <div className="h-full overflow-y-auto print:h-auto print:overflow-visible">
      <div className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6 print:max-w-none print:p-0">
        <div className="flex items-center justify-between gap-2 print:hidden">
          <Link to={valid ? `/trips/${id}` : '/trips'} className="inline-flex items-center gap-1 text-xs text-muted hover:text-fg">
            <ArrowLeft className="size-3.5" />
            Viaje
          </Link>
          {built?.kind === 'ready' && (
            <Button size="sm" variant="outline" onClick={() => window.print()}>
              <Printer />
              Imprimir
            </Button>
          )}
        </div>
        {!valid ? (
          <Empty>Este viaje no existe.</Empty>
        ) : q.isPending ? (
          <div className="flex justify-center p-8" role="status" aria-label="Cargando reporte">
            <Spinner />
          </div>
        ) : !built ? (
          <Empty>
            <div role="alert" className="space-y-3">
              <p>{errorText(q.error)}</p>
              <Button variant="outline" size="sm" onClick={() => void q.refetch()} disabled={q.isFetching}>
                Reintentar
              </Button>
            </div>
          </Empty>
        ) : built.kind === 'unavailable' ? (
          <Empty>{built.text}</Empty>
        ) : (
          <TripReport report={built.report} />
        )}
      </div>
    </div>
  )
}
