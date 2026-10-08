import { ArrowLeft, Check, ChevronDown, Save, Search } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { Geofence, Group } from '@/api'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useGroupNames, useGroups } from '@/features/live/useCatalog'
import { useUnitRows } from '@/features/live/useUnitRows'
import { cn } from '@/lib/utils'
import { useGeofenceLinks, useUpdateGeofenceLinks } from './hooks'

interface Props {
  geofence: Geofence
  onClose: () => void
}

/** Cambios marcados sobre el estado guardado: id → asignada sí/no */
type Toggles = Map<number, boolean>

const toggle = (map: Toggles, id: number, value: boolean, initial: boolean): Toggles => {
  const next = new Map(map)
  if (value === initial) next.delete(id)
  else next.set(id, value)
  return next
}

/** Grupo y todos sus padres: una geocerca asignada a un grupo vale para sus subgrupos */
function ancestors(groupId: number | null, byId: Map<number, Group>) {
  const ids: number[] = []
  for (
    let g = groupId ? byId.get(groupId) : undefined;
    g && !ids.includes(g.id);
    g = g.parentId ? byId.get(g.parentId) : undefined
  ) {
    ids.push(g.id)
  }
  return ids
}

export function GeofenceAssign({ geofence, onClose }: Props) {
  const rows = useUnitRows()
  const groups = useGroups().data
  const groupNames = useGroupNames(groups)
  const unitIds = useMemo(() => rows.map((r) => r.unit.id), [rows])
  const groupIds = useMemo(() => (groups ?? []).map((g) => g.id), [groups])
  const links = useGeofenceLinks(unitIds, groupIds)
  const update = useUpdateGeofenceLinks()

  const [unitToggles, setUnitToggles] = useState<Toggles>(new Map())
  const [groupToggles, setGroupToggles] = useState<Toggles>(new Map())
  const [query, setQuery] = useState('')
  const [onlyAssigned, setOnlyAssigned] = useState(false)
  const [groupsOpen, setGroupsOpen] = useState(false)

  const initialUnit = (id: number) => links.data?.units.get(id)?.has(geofence.id) ?? false
  const initialGroup = (id: number) => links.data?.groups.get(id)?.has(geofence.id) ?? false
  const unitChecked = (id: number) => unitToggles.get(id) ?? initialUnit(id)
  const groupChecked = (id: number) => groupToggles.get(id) ?? initialGroup(id)

  const byId = useMemo(() => new Map((groups ?? []).map((g) => [g.id, g])), [groups])
  /** Grupo (o grupo padre) por el que la unidad hereda la geocerca */
  const inheritedFrom = (groupId: number | null) => ancestors(groupId, byId).find(groupChecked)

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return rows.filter(
      (r) =>
        (!q || r.unit.name.toLowerCase().includes(q) || r.unit.uniqueId.toLowerCase().includes(q)) &&
        (!onlyAssigned || (unitToggles.get(r.unit.id) ?? initialUnit(r.unit.id))),
    )
    // initialUnit depende de links.data
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, query, onlyAssigned, unitToggles, links.data])

  const sortedGroups = useMemo(
    () =>
      [...(groups ?? [])].sort((a, b) => (groupNames.get(a.id) ?? '').localeCompare(groupNames.get(b.id) ?? '', 'es')),
    [groups, groupNames],
  )

  const assignedCount = rows.filter((r) => unitChecked(r.unit.id)).length
  const pick = (toggles: Toggles, value: boolean) => [...toggles].filter(([, v]) => v === value).map(([id]) => id)
  const changes = {
    geofenceId: geofence.id,
    addUnits: pick(unitToggles, true),
    removeUnits: pick(unitToggles, false),
    addGroups: pick(groupToggles, true),
    removeGroups: pick(groupToggles, false),
  }
  const added = changes.addUnits.length + changes.addGroups.length
  const removed = changes.removeUnits.length + changes.removeGroups.length

  const setVisible = (value: boolean) =>
    setUnitToggles((t) => visible.reduce((acc, r) => toggle(acc, r.unit.id, value, initialUnit(r.unit.id)), t))

  const save = () => update.mutate(changes, { onSuccess: onClose })

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-2 border-b border-line px-3 py-2.5">
        <Button variant="ghost" size="icon-sm" onClick={onClose} title="Volver">
          <ArrowLeft />
        </Button>
        <div className="min-w-0">
          <h3 className="truncate text-sm font-semibold">{geofence.name}</h3>
          <p className="text-[11px] text-muted">Unidades que controla esta geocerca</p>
        </div>
      </header>

      {links.isPending ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-xs text-muted">
          <Spinner />
          <p>
            Leyendo asignaciones… {links.progress.done} / {links.progress.total}
          </p>
          <div className="h-1 w-40 overflow-hidden rounded-full bg-hover">
            <div
              className="h-full bg-brand transition-all"
              style={{ width: `${links.progress.total ? (links.progress.done / links.progress.total) * 100 : 0}%` }}
            />
          </div>
        </div>
      ) : links.isError ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-sm text-muted">
          No se pudieron leer las asignaciones.
          <Button variant="outline" size="sm" onClick={() => links.refetch()}>
            Reintentar
          </Button>
        </div>
      ) : (
        <>
          <div className="space-y-2 p-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint" />
              <Input
                placeholder="Buscar unidad…"
                className="pl-9"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <div className="flex items-center gap-3 text-xs">
              <label className="flex cursor-pointer items-center gap-1.5 text-muted">
                <input type="checkbox" checked={onlyAssigned} onChange={(e) => setOnlyAssigned(e.target.checked)} />
                Solo asignadas
              </label>
              <span className="ml-auto flex gap-2">
                <button className="text-brand hover:underline" onClick={() => setVisible(true)}>
                  Marcar {visible.length}
                </button>
                <button className="text-muted hover:text-fg hover:underline" onClick={() => setVisible(false)}>
                  Desmarcar
                </button>
              </span>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto border-t border-line">
            {sortedGroups.length > 0 && (
              <section className="border-b border-line">
                <button
                  onClick={() => setGroupsOpen((o) => !o)}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-semibold text-muted hover:bg-hover"
                >
                  <ChevronDown className={cn('size-3.5 transition-transform', !groupsOpen && '-rotate-90')} />
                  Grupos
                  <span className="data ml-auto font-normal text-faint">
                    {sortedGroups.filter((g) => groupChecked(g.id)).length} asignados
                  </span>
                </button>
                {groupsOpen && (
                  <ul className="px-1.5 pb-1">
                    {sortedGroups.map((g) => (
                      <CheckRow
                        key={g.id}
                        checked={groupChecked(g.id)}
                        changed={groupToggles.has(g.id)}
                        label={groupNames.get(g.id) ?? g.name}
                        hint="Todas sus unidades"
                        onChange={(v) => setGroupToggles((t) => toggle(t, g.id, v, initialGroup(g.id)))}
                      />
                    ))}
                  </ul>
                )}
              </section>
            )}

            {visible.length === 0 ? (
              <p className="p-6 text-center text-sm text-muted">No hay unidades que coincidan.</p>
            ) : (
              <ul className="px-1.5 py-1">
                {visible.map(({ unit }) => {
                  const via = inheritedFrom(unit.groupId)
                  return (
                    <CheckRow
                      key={unit.id}
                      checked={unitChecked(unit.id)}
                      changed={unitToggles.has(unit.id)}
                      label={unit.name}
                      hint={via ? `Por el grupo ${groupNames.get(via) ?? ''}` : undefined}
                      onChange={(v) => setUnitToggles((t) => toggle(t, unit.id, v, initialUnit(unit.id)))}
                    />
                  )
                })}
              </ul>
            )}
          </div>

          {update.isError && (
            <p className="px-3 pt-2 text-xs text-red-400">No se pudo guardar: {update.error.message}</p>
          )}
          <footer className="flex items-center gap-2 border-t border-line p-3">
            <span className="data min-w-0 flex-1 text-[11px] text-muted">
              {added || removed ? (
                <>
                  {added > 0 && <span className="text-green-400">+{added} </span>}
                  {removed > 0 && <span className="text-red-400">−{removed}</span>}
                </>
              ) : (
                `${assignedCount} unidades`
              )}
            </span>
            <Button variant="outline" size="sm" onClick={onClose}>
              Cancelar
            </Button>
            <Button size="sm" disabled={!(added || removed) || update.isPending} onClick={save}>
              {update.isPending ? <Spinner className="text-current" /> : <Save />}
              Guardar
            </Button>
          </footer>
        </>
      )}
    </div>
  )
}

function CheckRow({
  checked,
  changed,
  label,
  hint,
  onChange,
}: {
  checked: boolean
  changed: boolean
  label: string
  hint?: string
  onChange: (checked: boolean) => void
}) {
  return (
    <li>
      <button
        onClick={() => onChange(!checked)}
        className={cn(
          'flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-hover',
          changed && 'bg-brand/5',
        )}
      >
        <span
          className={cn(
            'flex size-4 shrink-0 items-center justify-center rounded border',
            checked ? 'border-brand bg-brand text-brand-foreground' : 'border-line-strong',
          )}
        >
          {checked && <Check className="size-3" strokeWidth={3} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm">{label}</span>
          {hint && <span className="block truncate text-[11px] text-faint">{hint}</span>}
        </span>
        {changed && <span className="size-1.5 shrink-0 rounded-full bg-brand" title="Cambio sin guardar" />}
      </button>
    </li>
  )
}
