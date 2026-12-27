import { Car, Pencil, Plus, Timer, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { Group } from '@/api'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { useSession } from '@/features/auth/hooks'
import { useGroupNames, useGroups } from '@/features/live/useCatalog'
import { DeleteDialog, NameDialog } from './GroupDialog'
import { useLive } from '@/stores/live'
import { GroupIdleDialog } from './GroupIdleDialog'
import { GroupVehiclesDialog } from './GroupVehiclesDialog'
import { groupTree } from './groupRules'

type Dialog = { kind: 'new' } | { kind: 'edit' | 'delete' | 'units' | 'idle'; group: Group }

/** Indent per level in px, capped so deep trees stay readable at 360px */
const indent = (depth: number) => Math.min(depth, 4) * 16

export function GroupsTab() {
  const session = useSession().data
  const writer = !(session?.readonly ?? true)
  // El control de ralentí vincula avisos para todo el grupo: solo administradores
  const idleEditor = writer && (session?.admin ?? false)
  const groups = useGroups()
  const names = useGroupNames(groups.data)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const close = () => setDialog(null)
  const list = groupTree(groups.data ?? [])
  const unitsById = useLive((s) => s.units)
  const counts = useMemo(() => {
    const c = new Map<number, number>()
    for (const u of Object.values(unitsById)) if (u.groupId !== null) c.set(u.groupId, (c.get(u.groupId) ?? 0) + 1)
    return c
  }, [unitsById])

  return (
    <section className="space-y-3">
      {writer && (
        <Button size="sm" onClick={() => setDialog({ kind: 'new' })}>
          <Plus />
          Nuevo grupo
        </Button>
      )}
      {groups.isPending ? (
        <Spinner />
      ) : groups.isError ? (
        <p className="text-xs text-red-400">
          No se pudieron cargar los grupos.{' '}
          <button type="button" className="font-medium text-brand hover:underline" onClick={() => groups.refetch()}>
            Reintentar
          </button>
        </p>
      ) : list.length === 0 ? (
        <p className="rounded-xl border border-line bg-elevated p-3 text-sm text-muted">Todavía no hay grupos.</p>
      ) : (
        <ul className="glass divide-y divide-line rounded-2xl">
          {list.map(({ group: g, depth }) => (
            <li key={g.id} aria-level={depth + 1} aria-label={names.get(g.id) ?? g.name} className="flex items-center gap-2 py-2.5 pr-3" style={{ paddingLeft: 12 + indent(depth) }}>
              <span className="min-w-0 flex-1 truncate text-sm" title={names.get(g.id) ?? g.name}>
                {depth > 0 ? g.name : (names.get(g.id) ?? g.name)}
              </span>
              {g.idleMinutes !== undefined && (
                <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-400" title="Control de ralentí activado">
                  Ralentí {g.idleMinutes} min
                </span>
              )}
              {idleEditor && (
                <Button variant="ghost" size="icon-sm" className="max-sm:size-11" title="Control de ralentí" aria-label={`Control de ralentí de ${names.get(g.id) ?? g.name}`} onClick={() => setDialog({ kind: 'idle', group: g })}>
                  <Timer />
                </Button>
              )}
              {writer && (
                <>
                  <Button variant="ghost" size="sm" className="max-sm:h-11" aria-label={`Vehículos de ${names.get(g.id) ?? g.name}`} onClick={() => setDialog({ kind: 'units', group: g })}>
                    <Car />
                    Vehículos ({counts.get(g.id) ?? 0})
                  </Button>
                  <Button variant="ghost" size="icon-sm" className="max-sm:size-11" title="Editar" aria-label={`Editar ${names.get(g.id) ?? g.name}`} onClick={() => setDialog({ kind: 'edit', group: g })}>
                    <Pencil />
                  </Button>
                  <Button variant="ghost" size="icon-sm" className="max-sm:size-11" title="Eliminar" aria-label={`Eliminar ${names.get(g.id) ?? g.name}`} onClick={() => setDialog({ kind: 'delete', group: g })}>
                    <Trash2 />
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {dialog?.kind === 'new' && <NameDialog groups={groups.data ?? []} onClose={close} />}
      {dialog?.kind === 'edit' && <NameDialog group={dialog.group} groups={groups.data ?? []} onClose={close} />}
      {dialog?.kind === 'units' && <GroupVehiclesDialog group={dialog.group} onClose={close} />}
      {dialog?.kind === 'idle' && <GroupIdleDialog group={dialog.group} fullName={names.get(dialog.group.id) ?? dialog.group.name} onClose={close} />}
      {dialog?.kind === 'delete' && <DeleteDialog group={dialog.group} fullName={names.get(dialog.group.id) ?? dialog.group.name} onClose={close} />}
    </section>
  )
}
