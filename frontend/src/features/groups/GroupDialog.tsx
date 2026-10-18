import { X } from 'lucide-react'
import { useEffect, useReducer, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, type Group } from '@/api'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Input, Label } from '@/components/ui/input'
import { useModal } from '@/lib/useModal'
import { BLOCKED_COPY, canDelete, deleteCopy, deleteReducer, validateGroupName } from './groupRules'
import { useGroupMutations } from './hooks'

const errorText = (e: unknown) => (e instanceof Error ? e.message : 'No pudimos completar la acción. Intentá de nuevo más tarde.')

function Shell({ title, busy, onClose, children }: { title: string; busy: boolean; onClose: () => void; children: React.ReactNode }) {
  const close = () => {
    if (!busy) onClose()
  }
  const ref = useModal(close, busy)
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex animate-fade-in items-end justify-center bg-black/60 p-3 backdrop-blur-sm sm:items-center"
      onClick={close}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="glass w-full max-w-md space-y-4 rounded-2xl p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-start justify-between gap-3">
          <h2 className="text-base font-semibold">{title}</h2>
          <Button variant="ghost" size="icon-sm" onClick={close} disabled={busy} title="Cerrar" aria-label="Cerrar">
            <X />
          </Button>
        </header>
        {children}
      </div>
    </div>,
    document.body,
  )
}

/** Creates a group, or renames it when `group` is given */
export function NameDialog({ group, groups, onClose }: { group?: Group; groups: Group[]; onClose: () => void }) {
  const { create, rename } = useGroupMutations()
  const [name, setName] = useState(group?.name ?? '')
  const m = group ? rename : create
  const invalid = validateGroupName(name, groups, group?.id)
  const submit = () => {
    if (invalid || m.isPending) return
    const done = { onSuccess: onClose }
    if (group) rename.mutate({ id: group.id, name: name.trim() }, done)
    else create.mutate(name.trim(), done)
  }
  return (
    <Shell title={group ? 'Renombrar grupo' : 'Nuevo grupo'} busy={m.isPending} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <div className="space-y-1.5">
          <Label htmlFor="group-name">Nombre</Label>
          <Input id="group-name" value={name} onChange={(e) => setName(e.target.value)} />
          {name && invalid && <p className="text-xs text-red-400">{invalid}</p>}
        </div>
        {m.isError && <p className="text-xs text-red-400">{errorText(m.error)}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={m.isPending}>
            Cancelar
          </Button>
          <Button type="submit" disabled={!!invalid || m.isPending}>
            {m.isPending && <Spinner />}
            Guardar
          </Button>
        </div>
      </form>
    </Shell>
  )
}

/** Confirm dialog driven by the delete-guard state machine (check on open, re-check before DELETE) */
export function DeleteDialog({ group, onClose }: { group: Group; onClose: () => void }) {
  const removeGroup = useGroupMutations().remove.mutateAsync
  const [state, dispatch] = useReducer(deleteReducer, { phase: 'checking' })
  const { phase } = state

  useEffect(() => {
    if (phase !== 'checking' && phase !== 'rechecking' && phase !== 'deleting') return
    let live = true
    const run =
      phase === 'deleting'
        ? removeGroup(group.id).then(
            () => live && dispatch({ type: 'deleted' }),
            (e) => live && dispatch({ type: 'deleteFailed', message: errorText(e) }),
          )
        : // `all` is safe for any user: they only get what they may see
          api.getGroupUsage(group.id, { all: true }).then(
            (usage) => live && dispatch({ type: 'checked', usage }),
            (e) => live && dispatch({ type: 'checkFailed', message: errorText(e) }),
          )
    void run
    return () => {
      live = false
    }
  }, [phase, group.id, removeGroup])

  useEffect(() => {
    if (phase === 'done') onClose()
  }, [phase, onClose])

  const busy = phase === 'checking' || phase === 'rechecking' || phase === 'deleting'
  return (
    <Shell title="Eliminar grupo" busy={phase === 'deleting'} onClose={onClose}>
      <p className="text-sm text-muted">{deleteCopy(group.name)}</p>
      {busy && (
        <p className="flex items-center gap-2 text-xs text-muted">
          <Spinner className="size-3.5" />
          {phase === 'deleting' ? 'Eliminando…' : 'Verificando el grupo…'}
        </p>
      )}
      {phase === 'blocked' && <p className="text-xs text-amber-400">{BLOCKED_COPY}</p>}
      {(state.phase === 'error' || state.phase === 'failed') && <p className="text-xs text-red-400">{state.message}</p>}
      <div className="flex justify-end gap-2">
        {phase === 'error' && (
          <Button type="button" variant="outline" onClick={() => dispatch({ type: 'retry' })}>
            Reintentar
          </Button>
        )}
        <Button type="button" variant="ghost" onClick={onClose} disabled={phase === 'deleting'}>
          Cancelar
        </Button>
        <Button type="button" disabled={!canDelete(state)} onClick={() => dispatch({ type: 'confirm' })}>
          Eliminar
        </Button>
      </div>
    </Shell>
  )
}
