import { RotateCcw, TriangleAlert, WifiOff } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useMeter, useTrips } from './hooks'
import { formatKmOrDash, meterDisplay, TRIPS_SHOWN } from './partial'
import { ResetDialog } from './ResetDialog'
import { TripsTable } from './TripsTable'

/** Partial (trip) meter of a unit, with reset and its latest saved trips. Lives inside the "Kilometraje" card */
export function TripMeter({ deviceId, unitName }: { deviceId: number; unitName: string }) {
  const meter = useMeter(deviceId)
  const trips = useTrips(deviceId, meter.isSuccess)
  const [resetting, setResetting] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  if (!meter.data) {
    // The service is optional infrastructure: when it fails the rest of the panel must work as always
    if (meter.isError) {
      return (
        <p className="data mt-2.5 border-t border-line pt-2.5 text-[11px] text-faint">
          El parcial no está disponible en este momento.
        </p>
      )
    }
    return (
      <div className="mt-3 flex justify-center border-t border-line pt-3">
        <Spinner className="size-3.5" />
      </div>
    )
  }

  const m = meter.data
  const d = meterDisplay(m)
  const shown = trips.data?.slice(0, TRIPS_SHOWN) ?? []

  return (
    <div className="mt-3 space-y-3 border-t border-line pt-3">
      <div className="flex items-end gap-3">
        <div className="min-w-0 flex-1 leading-tight">
          <div className="eyebrow">Parcial</div>
          <div className="data mt-0.5 truncate text-lg font-semibold">{formatKmOrDash(d.partial)}</div>
          <div className="data text-[11px] text-faint">{d.since}</div>
        </div>
        {d.canReset && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setNotice(null)
              setResetting(true)
            }}
          >
            <RotateCcw />
            Poner a cero
          </Button>
        )}
      </div>

      {notice && <Hint icon={<TriangleAlert />} warn>{notice}</Hint>}
      {meter.isError && <Hint icon={<WifiOff />}>No se pudo actualizar: se muestran los últimos valores conocidos.</Hint>}
      {d.offline && !d.noAccess && <Hint icon={<WifiOff />}>Sin conexión con el equipo: se muestran los últimos valores conocidos.</Hint>}
      {d.noAccess && (
        <Hint icon={<TriangleAlert />} warn>
          El servicio de kilometraje no tiene acceso a esta unidad: se muestran los últimos valores conocidos. Avisá a un administrador.
        </Hint>
      )}
      {d.mismatch && (
        <Hint icon={<TriangleAlert />} warn>
          La fuente del odómetro cambió desde que arrancó el parcial, por eso no es confiable.
        </Hint>
      )}
      {d.clamped && !d.mismatch && (
        <Hint icon={<TriangleAlert />} warn>
          El odómetro retrocedió: el parcial se muestra como 0 km.
        </Hint>
      )}

      {shown.length > 0 && (
        <div className="space-y-1.5">
          <h4 className="eyebrow">Últimos viajes</h4>
          <TripsTable trips={shown} />
        </div>
      )}

      {resetting && <ResetDialog unitName={unitName} meter={m} display={d} onClose={() => setResetting(false)} onStale={setNotice} />}
    </div>
  )
}

function Hint({ icon, warn, children }: { icon: ReactNode; warn?: boolean; children: ReactNode }) {
  return (
    <p className={cn('flex items-start gap-1.5 text-[11px] [&_svg]:mt-px [&_svg]:size-3 [&_svg]:shrink-0', warn ? 'text-amber-400' : 'text-faint')}>
      {icon}
      <span>{children}</span>
    </p>
  )
}
