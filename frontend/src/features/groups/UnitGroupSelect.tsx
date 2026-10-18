import type { Unit } from '@/api'
import { Spinner } from '@/components/Spinner'
import { useSession } from '@/features/auth/hooks'
import { useGroupNames, useGroups } from '@/features/live/useCatalog'
import { groupOptions, shouldFetch } from './groupRules'
import { useSetUnitGroup } from './hooks'

/** Group of a vehicle: a native select for writers, plain text for readonly users. Fetches only while `open` */
export function UnitGroupSelect({ unit, open }: { unit: Unit; open: boolean }) {
  const writer = !(useSession().data?.readonly ?? true)
  const groups = useGroups(shouldFetch(open))
  const names = useGroupNames(groups.data)
  const save = useSetUnitGroup(unit.id)

  if (groups.isPending) return <Spinner className="size-3.5" />
  if (groups.isError)
    return (
      <p className="text-xs text-red-400">
        No se pudieron cargar los grupos.{' '}
        <button type="button" className="font-medium text-brand hover:underline" onClick={() => groups.refetch()}>
          Reintentar
        </button>
      </p>
    )

  if (!writer) return <p className="text-sm">{unit.groupId ? (names.get(unit.groupId) ?? 'Sin grupo') : 'Sin grupo'}</p>

  return (
    <div className="space-y-1.5">
      <select
        aria-label="Grupo de la unidad"
        value={unit.groupId ? String(unit.groupId) : ''}
        disabled={save.isPending}
        onChange={(e) => save.mutate(e.target.value ? Number(e.target.value) : null)}
        className="h-9 w-full rounded-lg border border-line bg-elevated px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 disabled:opacity-40"
      >
        {groupOptions(groups.data ?? [], names).map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {save.isError && <p className="text-xs text-red-400">{save.error.message}</p>}
    </div>
  )
}
