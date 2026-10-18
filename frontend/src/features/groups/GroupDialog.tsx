import { useEffect, useReducer, useState } from 'react'
import { api, type Group } from '@/api'
import { Shell } from '@/components/Modal'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Input, Label, Select } from '@/components/ui/input'
import { errorText } from '@/lib/errors'
import { isUnchangedName } from '@/lib/names'
import { BLOCKED_COPY, canDelete, deleteCopy, deleteReducer, parentOptions, parseGroupChoice, runDeleteStep, validateGroupName } from './groupRules'
import { useGroupMutations } from './hooks'

/** Creates a group, or edits name and parent when `group` is given */
export function NameDialog({ group, groups, onClose }: { group?: Group; groups: Group[]; onClose: () => void }) {
  const { create, update } = useGroupMutations()
  const [name, setName] = useState(group?.name ?? '')
  const [parent, setParent] = useState(group?.parentId ? String(group.parentId) : '')
  const parentId = parseGroupChoice(parent)
  const m = group ? update : create
  const invalid = validateGroupName(name, groups, group?.id, parentId)
  const unchanged = isUnchangedName(name, group?.name) && parentId === (group?.parentId ?? null)
  const submit = () => {
    if (invalid || unchanged || m.isPending) return
    const done = { onSuccess: onClose }
    if (group) update.mutate({ id: group.id, name: name.trim(), parentId }, done)
    else create.mutate({ name: name.trim(), parentId }, done)
  }
  return (
    <Shell title={group ? 'Editar grupo' : 'Nuevo grupo'} busy={m.isPending} onClose={onClose}>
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
          {name && invalid && <p role="alert" className="text-xs text-red-400">{invalid}</p>}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="group-parent">Grupo padre</Label>
          <Select id="group-parent" value={parent} onChange={(e) => setParent(e.target.value)}>
            {parentOptions(groups, group?.id, group?.parentId).map((o) => (
              <option key={o.value} value={o.value} disabled={o.disabled}>
                {o.label}
              </option>
            ))}
          </Select>
        </div>
        {m.isError && <p role="alert" className="text-xs text-red-400">{errorText(m.error)}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={m.isPending}>
            Cancelar
          </Button>
          <Button type="submit" disabled={!!invalid || unchanged || m.isPending}>
            {m.isPending && <Spinner />}
            Guardar
          </Button>
        </div>
      </form>
    </Shell>
  )
}

/** Confirm dialog driven by the delete-guard state machine (check on open, re-check before DELETE) */
export function DeleteDialog({ group, fullName, onClose }: { group: Group; fullName: string; onClose: () => void }) {
  const removeGroup = useGroupMutations().remove.mutateAsync
  const [state, dispatch] = useReducer(deleteReducer, { phase: 'checking' })
  const { phase } = state

  useEffect(() => {
    if (phase !== 'checking' && phase !== 'rechecking' && phase !== 'deleting') return
    let live = true
    void runDeleteStep(phase, group.id, { getGroupUsage: (id, opts) => api.getGroupUsage(id, opts), deleteGroup: removeGroup }).then((event) => {
      if (live) dispatch(event)
    })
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
      <p className="text-sm text-muted">{deleteCopy(fullName)}</p>
      {busy && (
        <p aria-live="polite" className="flex items-center gap-2 text-xs text-muted">
          <Spinner className="size-3.5" />
          {phase === 'deleting' ? 'Eliminando…' : 'Verificando el grupo…'}
        </p>
      )}
      {phase === 'blocked' && <p role="alert" className="text-xs text-amber-400">{BLOCKED_COPY}</p>}
      {(state.phase === 'error' || state.phase === 'failed') && <p role="alert" className="text-xs text-red-400">{state.message}</p>}
      <div className="flex flex-wrap justify-end gap-2">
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
