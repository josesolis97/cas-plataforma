import type { Unit } from '@/api'
import { Spinner } from '@/components/Spinner'
import { useSession } from '@/features/auth/hooks'
import { driverOptions, driverSelection } from './driverRules'
import { useDrivers, useSetUnitDriver, useUnitDriverIds } from './hooks'

/** Driver of a vehicle: a native select for writers, plain text for readonly users. Mounts only while its section is open */
export function UnitDriverSelect({ unit }: { unit: Unit }) {
  const writer = !(useSession().data?.readonly ?? true)
  const drivers = useDrivers()
  const linked = useUnitDriverIds(unit.id)
  const save = useSetUnitDriver(unit.id)

  if (drivers.isPending || linked.isPending) return <Spinner className="size-3.5" />
  if (drivers.isError || linked.isError)
    return (
      <p className="text-xs text-red-400">
        No se pudo cargar el conductor.{' '}
        <button
          type="button"
          className="font-medium text-brand hover:underline"
          onClick={() => {
            if (drivers.isError) void drivers.refetch()
            if (linked.isError) void linked.refetch()
          }}
        >
          Reintentar
        </button>
      </p>
    )

  const current = driverSelection(linked.data ?? [])
  if (!writer) return <p className="text-sm">{drivers.data?.find((d) => d.id === current)?.name ?? 'Sin conductor'}</p>

  return (
    <div className="space-y-1.5">
      <select
        aria-label="Conductor de la unidad"
        value={current === null ? '' : String(current)}
        disabled={save.isPending}
        onChange={(e) => save.mutate(e.target.value ? Number(e.target.value) : null)}
        className="h-9 w-full rounded-lg border border-line bg-elevated px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 disabled:opacity-40"
      >
        {driverOptions(drivers.data ?? []).map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {save.isError && <p role="alert" className="text-xs text-red-400">{save.error.message}</p>}
    </div>
  )
}
