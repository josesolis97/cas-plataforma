import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type { Group } from '@/api'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { useSession } from '@/features/auth/hooks'
import { useGroupNames, useGroups } from '@/features/live/useCatalog'
import { DeleteDialog, NameDialog } from './GroupDialog'
import { sortGroups } from './groupRules'

type Dialog = { kind: 'new' } | { kind: 'rename' | 'delete'; group: Group }

export function GroupsTab() {
  const writer = !(useSession().data?.readonly ?? true)
  const groups = useGroups()
  const names = useGroupNames(groups.data)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const close = () => setDialog(null)
  const list = sortGroups(groups.data ?? [], names)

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
          {list.map((g) => (
            <li key={g.id} className="flex items-center gap-2 px-3 py-2.5">
              <span className="min-w-0 flex-1 truncate text-sm">{names.get(g.id) ?? g.name}</span>
              {writer && (
                <>
                  <Button variant="ghost" size="icon-sm" className="max-sm:size-11" title="Renombrar" aria-label={`Renombrar ${names.get(g.id) ?? g.name}`} onClick={() => setDialog({ kind: 'rename', group: g })}>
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
      {dialog?.kind === 'rename' && <NameDialog group={dialog.group} groups={groups.data ?? []} onClose={close} />}
      {dialog?.kind === 'delete' && <DeleteDialog group={dialog.group} fullName={names.get(dialog.group.id) ?? dialog.group.name} onClose={close} />}
    </section>
  )
}
