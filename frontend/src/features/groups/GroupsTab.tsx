import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type { Group } from '@/api'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { useSession } from '@/features/auth/hooks'
import { useGroupNames, useGroups } from '@/features/live/useCatalog'
import { DeleteDialog, NameDialog } from './GroupDialog'
import { groupTree } from './groupRules'

type Dialog = { kind: 'new' } | { kind: 'edit' | 'delete'; group: Group }

/** Indent per level in px, capped so deep trees stay readable at 360px */
const indent = (depth: number) => Math.min(depth, 4) * 16

export function GroupsTab() {
  const writer = !(useSession().data?.readonly ?? true)
  const groups = useGroups()
  const names = useGroupNames(groups.data)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const close = () => setDialog(null)
  const list = groupTree(groups.data ?? [])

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
              {writer && (
                <>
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
      {dialog?.kind === 'delete' && <DeleteDialog group={dialog.group} fullName={names.get(dialog.group.id) ?? dialog.group.name} onClose={close} />}
    </section>
  )
}
