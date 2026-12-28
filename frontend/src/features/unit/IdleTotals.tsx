import { useQuery } from '@tanstack/react-query'
import { Spinner } from '@/components/Spinner'
import { fetchIdle, fetchIdleToday } from '@/features/odometer/service'
import { dayjs, formatDuration } from '@/lib/format'
import { sumIdle, type IdleSum } from '@/lib/idle'

/** El servicio recalcula el día en curso cada 2 minutos */
const REFRESH_MS = 2 * 60_000

/** Ralentí de hoy y de los últimos 7 días (hoy incluido, como los km), dentro de la tarjeta "Kilometraje" */
export function IdleTotals({ deviceId, limit }: { deviceId: number; limit: number }) {
  const day = dayjs().format('YYYY-MM-DD')
  const today = useQuery({
    queryKey: ['idle-today', deviceId, day],
    queryFn: () => fetchIdleToday(deviceId),
    staleTime: REFRESH_MS,
    refetchInterval: (q) => (q.state.status === 'error' ? false : REFRESH_MS),
    retry: false,
  })
  const closed = useQuery({
    queryKey: ['idle-week', deviceId, day],
    queryFn: () => fetchIdle([deviceId], dayjs().subtract(6, 'day').format('YYYY-MM-DD'), dayjs().subtract(1, 'day').format('YYYY-MM-DD')),
    staleTime: 10 * 60_000,
    retry: false,
  })
  const todaySum = today.data ? sumIdle(today.data.episodes, limit) : null
  const weekSum = today.data && closed.data ? sumIdle([...closed.data.episodes, ...today.data.episodes], limit) : null
  const incomplete = !!closed.data && closed.data.devices.some((d) => d.processedDays < closed.data.closedDays)

  return (
    <div className="mt-3 border-t border-line pt-3">
      <div className="eyebrow">Ralentí · motor encendido sin moverse</div>
      <div className="mt-1.5 grid grid-cols-2 gap-2">
        <Total label="Hoy" sum={todaySum} pending={today.isPending} limit={limit} />
        <Total label="7 días" sum={weekSum} pending={today.isPending || closed.isPending} limit={limit} />
      </div>
      {incomplete && <p className="mt-1.5 text-[11px] text-faint">Faltan calcular algunos días anteriores.</p>}
    </div>
  )
}

function Total({ label, sum, pending, limit }: { label: string; sum: IdleSum | null; pending: boolean; limit: number }) {
  return (
    <div className="min-w-0">
      <div className="eyebrow">{label}</div>
      <div className="data mt-0.5 text-sm font-semibold">
        {pending ? <Spinner className="size-3.5" /> : sum ? formatDuration(sum.ms) : '—'}
      </div>
      {sum && (
        <div className="text-[11px] text-faint">
          {sum.count} {sum.count === 1 ? 'vez' : 'veces'}
          {sum.over > 0 && <span className="text-amber-400"> · {sum.over} de {limit} min o más</span>}
        </div>
      )}
    </div>
  )
}
