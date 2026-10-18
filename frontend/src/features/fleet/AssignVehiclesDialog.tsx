import { useMemo, useState, type ReactNode } from 'react'
import { ApiError, type Unit } from '@/api'
import { Shell } from '@/components/Modal'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { errorText } from '@/lib/errors'
import { runBatch } from '@/lib/batch'
import { filterUnits } from './assignRules'

/** Una escritura pendiente de un vehículo; `run` aplica el cambio en el servidor */
export interface AssignTask {
  unitId: number
  run: () => Promise<unknown>
}

const WRITE_LIMIT = 4

/** Sesión vencida: seguir escribiendo fallaría en cada vehículo */
const isExpired = (e: unknown) => e instanceof ApiError && e.status === 401

/**
 * Checklist buscable de vehículos con guardado por diff. Cada pantalla aporta qué mostrar por vehículo (`hint`),
 * el aviso al tildar (`warning`) y cómo convertir la selección en escrituras (`plan`).
 */
export function AssignVehiclesDialog({ title, units, initial, hint, warning, locked, notice, plan, onSettled, onClose }: {
  title: string
  units: Unit[]
  initial: Set<number>
  hint: (u: Unit) => string
  warning: (u: Unit) => string | null
  /** Vehículos que todavía no se pueden tildar (p. ej. su asignación actual se está leyendo) */
  locked?: (u: Unit) => boolean
  /** Aviso fijo sobre la lista (p. ej. lecturas que fallaron) */
  notice?: ReactNode
  plan: (selected: Set<number>) => AssignTask[]
  /** Se llama con los vehículos intentados tras cada tanda, también los fallidos: pudieron quedar a medias */
  onSettled: (unitIds: number[]) => void
  onClose: () => void
}) {
  // Solo se guardan los cambios del usuario; el resto sale de `initial`, que puede ir llegando de a poco
  const [overrides, setOverrides] = useState(new Map<number, boolean>())
  const isOn = (id: number) => overrides.get(id) ?? initial.has(id)
  const selected = new Set(units.filter((u) => isOn(u.id)).map((u) => u.id))
  const [query, setQuery] = useState('')
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [failed, setFailed] = useState<{ task: AssignTask; error: unknown }[]>([])
  const [fatal, setFatal] = useState<unknown>(null)
  const byId = useMemo(() => new Map(units.map((u) => [u.id, u])), [units])
  const shown = filterUnits(units, query)
  const saving = progress !== null
  const frozen = failed.length > 0 || fatal !== null
  const pending = plan(selected).length

  const write = async (tasks: AssignTask[]) => {
    setProgress({ done: 0, total: tasks.length })
    const r = await runBatch(tasks, (t) => t.run(), { limit: WRITE_LIMIT, fatal: isExpired, onProgress: (done, total) => setProgress({ done, total }) })
    onSettled([...r.ok.map((o) => o.item.unitId), ...r.failed.map((f) => f.item.unitId)])
    setProgress(null)
    if ('fatal' in r) {
      setFatal(r.fatal)
      return
    }
    setFailed(r.failed.map((f) => ({ task: f.item, error: f.error })))
    if (!r.failed.length) onClose()
  }

  const toggle = (id: number) => setOverrides((m) => new Map(m).set(id, !isOn(id)))

  return (
    <Shell title={title} busy={saving} onClose={onClose}>
      <Input type="search" placeholder="Buscar vehículo" aria-label="Buscar vehículo" value={query} onChange={(e) => setQuery(e.target.value)} disabled={saving || frozen} />
      {notice}
      <ul className="max-h-[50dvh] divide-y divide-line overflow-y-auto rounded-xl border border-line">
        {shown.length === 0 && <li className="p-3 text-sm text-muted">No hay vehículos que coincidan.</li>}
        {shown.map((u) => {
          const note = isOn(u.id) && !initial.has(u.id) ? warning(u) : null
          return (
            <li key={u.id}>
              <label className="flex min-h-11 cursor-pointer items-start gap-3 px-3 py-2">
                <input type="checkbox" className="mt-1 size-4 accent-brand" checked={isOn(u.id)} disabled={saving || frozen || locked?.(u)} onChange={() => toggle(u.id)} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{u.name}</span>
                  <span className="block truncate text-xs text-muted">{hint(u)}</span>
                  <span aria-live="polite" className="block text-xs text-amber-400">
                    {note}
                  </span>
                </span>
              </label>
            </li>
          )
        })}
      </ul>
      {fatal !== null && (
        <p role="alert" className="text-xs text-red-400">
          {errorText(fatal)}
        </p>
      )}
      {fatal === null && failed.length > 0 && (
        <div role="alert" className="space-y-1 text-xs text-red-400">
          <p>No se pudo guardar {failed.length === 1 ? '1 vehículo' : `${failed.length} vehículos`}:</p>
          <ul className="list-disc pl-4">
            {failed.map((f) => (
              <li key={f.task.unitId}>
                {byId.get(f.task.unitId)?.name ?? f.task.unitId}: {errorText(f.error)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {saving && (
        <p aria-live="polite" className="flex items-center gap-2 text-xs text-muted">
          <Spinner className="size-3.5" />
          Guardando {progress.done} de {progress.total}
        </p>
      )}
      <div className="sticky bottom-0 -mx-5 -mb-5 flex flex-wrap justify-end gap-2 bg-surface-solid px-5 py-3">
        <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
          Cancelar
        </Button>
        {fatal !== null ? null : failed.length > 0 ? (
          <Button type="button" disabled={saving} onClick={() => write(failed.map((f) => f.task))}>
            Reintentar fallidos
          </Button>
        ) : (
          <Button type="button" disabled={saving || pending === 0} onClick={() => write(plan(selected))}>
            {saving && <Spinner />}
            Guardar{pending > 0 ? ` (${pending})` : ''}
          </Button>
        )}
      </div>
    </Shell>
  )
}
