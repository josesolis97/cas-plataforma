import { useQueryClient } from '@tanstack/react-query'
import { Check, ChevronDown, SlidersHorizontal, Search, X } from 'lucide-react'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { UnitAvatar } from '@/components/StateBadge'
import { Input, Label, Select } from '@/components/ui/input'
import { toCategory } from '@/lib/categories'
import { deviceLabel } from '@/lib/devices'
import { formatAgo, formatSpeed } from '@/lib/format'
import { STATE_META, STATE_ORDER, type UnitState } from '@/lib/status'
import { useInView } from '@/lib/useInView'
import { cn } from '@/lib/utils'
import { useAddress } from '@/features/unit/useAddress'
import type { UnitRow } from './useUnitRows'
import type { ValueFilterState } from './valueFilter'

/** "all" = todos los grupos, "none" = unidades sin grupo, número = id de grupo */
export type GroupFilter = 'all' | 'none' | number

interface Props {
  rows: UnitRow[]
  selectedId: number | null
  onSelect: (id: number) => void
  /** Nombre completo de cada grupo por id */
  groupNames: Map<number, string>
  groupFilter: GroupFilter
  onGroupFilter: (filter: GroupFilter) => void
  /** Tipo de GPS (según el protocolo); "none" = unidades que todavía no reportaron */
  typeFilter: ValueFilterState
  /** Modelo cargado en Traccar; "none" = sin modelo */
  modelFilter: ValueFilterState
  grouped: boolean
  onGrouped: (grouped: boolean) => void
}

const NO_GROUP = 'Sin grupo'
const NO_TYPE = 'Sin reportar'
const NO_MODEL = 'Sin modelo'

export function UnitList({
  rows,
  selectedId,
  onSelect,
  groupNames,
  groupFilter,
  onGroupFilter,
  typeFilter,
  modelFilter,
  grouped,
  onGrouped,
}: Props) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<UnitState | null>(null)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())

  const counts = useMemo(() => {
    const c = { moving: 0, idle: 0, stopped: 0, offline: 0 } satisfies Record<UnitState, number>
    for (const r of rows) c[r.state]++
    return c
  }, [rows])

  const queryClient = useQueryClient()
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    // Direcciones ya geocodificadas por las filas (las que no manda Traccar)
    const geocoded = (unitId: number) =>
      queryClient
        .getQueriesData<string | null>({ queryKey: ['geocode', unitId] })
        .some(([, a]) => a?.toLowerCase().includes(q))
    return rows.filter(
      (r) =>
        (!filter || r.state === filter) &&
        (!q ||
          r.unit.name.toLowerCase().includes(q) ||
          r.unit.uniqueId.toLowerCase().includes(q) ||
          r.unit.phone?.includes(q) ||
          deviceLabel(r.position?.protocol, r.unit.model)?.toLowerCase().includes(q) ||
          r.position?.address?.toLowerCase().includes(q) ||
          geocoded(r.unit.id)),
    )
  }, [rows, query, filter, queryClient])

  // Secciones por grupo, ordenadas por nombre y con "Sin grupo" al final
  const sections = useMemo(() => {
    if (!grouped) return null
    const map = new Map<string, UnitRow[]>()
    for (const r of visible) {
      const name = (r.unit.groupId && groupNames.get(r.unit.groupId)) || NO_GROUP
      map.set(name, [...(map.get(name) ?? []), r])
    }
    return [...map.entries()].sort(([a], [b]) =>
      a === NO_GROUP ? 1 : b === NO_GROUP ? -1 : a.localeCompare(b, 'es', { numeric: true }),
    )
  }, [grouped, visible, groupNames])

  const toggleSection = (name: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })

  const groupLabel =
    groupFilter === 'all' ? null : groupFilter === 'none' ? NO_GROUP : (groupNames.get(groupFilter) ?? null)

  const renderItems = (items: UnitRow[]) => (
    <ul className="px-1.5 py-1">
      {items.map((r) => (
        <UnitListItem key={r.unit.id} row={r} selected={r.unit.id === selectedId} onSelect={onSelect} />
      ))}
    </ul>
  )

  return (
    <div className="flex h-full flex-col">
      <div className="space-y-2.5 p-3">
        {/* Buscador + filtros */}
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint" />
            <Input
              placeholder="Buscar unidad, IMEI, modelo…"
              className="pl-9 pr-8"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button
                className="absolute right-2 top-1/2 -translate-y-1/2 text-faint hover:text-fg"
                onClick={() => setQuery('')}
                title="Limpiar"
              >
                <X className="size-4" />
              </button>
            )}
          </div>
          {(groupNames.size > 0 || typeFilter.counts.size > 0 || modelFilter.counts.size > 0) && (
            <FilterMenu
              groupNames={groupNames}
              groupFilter={groupFilter}
              onGroupFilter={onGroupFilter}
              typeFilter={typeFilter}
              modelFilter={modelFilter}
              grouped={grouped}
              onGrouped={onGrouped}
            />
          )}
        </div>

        {/* Estados: "Todas" + uno por estado; el activo muestra su nombre */}
        <div className="flex justify-between gap-0.5">
          <StateChip active={!filter} onClick={() => setFilter(null)} label="Todas" count={rows.length} />
          {STATE_ORDER.map((s) => (
            <StateChip
              key={s}
              active={filter === s}
              onClick={() => setFilter(filter === s ? null : s)}
              label={STATE_META[s].short}
              count={counts[s]}
              color={STATE_META[s].color}
            />
          ))}
        </div>

        {(groupLabel || typeFilter.value !== 'all' || modelFilter.value !== 'all') && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            {groupLabel && <FilterChip label="Grupo" value={groupLabel} onClear={() => onGroupFilter('all')} />}
            <ValueFilterChip label="Tipo" none={NO_TYPE} filter={typeFilter} />
            <ValueFilterChip label="Modelo" none={NO_MODEL} filter={modelFilter} />
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto border-t border-line">
        {visible.length === 0 ? (
          <p className="p-6 text-center text-sm text-muted">No hay unidades que coincidan.</p>
        ) : sections ? (
          sections.map(([name, items]) => (
            <section key={name}>
              <button
                onClick={() => toggleSection(name)}
                className="sticky top-0 z-[1] flex w-full items-center gap-2 border-b border-line bg-surface-solid/95 px-3 py-2 text-left backdrop-blur hover:bg-hover"
              >
                <ChevronDown
                  className={cn('size-3.5 text-faint transition-transform', collapsed.has(name) && '-rotate-90')}
                />
                <span className="truncate text-xs font-semibold text-muted">{name}</span>
                <span className="data ml-auto text-[11px] text-faint">{items.length}</span>
              </button>
              {!collapsed.has(name) && renderItems(items)}
            </section>
          ))
        ) : (
          renderItems(visible)
        )}
      </div>
    </div>
  )
}

function FilterChip({ label, value, onClear }: { label: string; value: string; onClear: () => void }) {
  return (
    <div className="flex min-w-0 items-center gap-2 text-xs text-muted">
      <span>{label}:</span>
      <span className="inline-flex min-w-0 items-center gap-1 rounded-md border border-brand/30 bg-brand/10 py-0.5 pl-2 pr-1 text-brand">
        <span className="truncate">{value}</span>
        <button onClick={onClear} title="Quitar filtro" className="rounded hover:bg-brand/20">
          <X className="size-3.5" />
        </button>
      </span>
    </div>
  )
}

function ValueFilterChip({ label, none, filter }: { label: string; none: string; filter: ValueFilterState }) {
  if (filter.value === 'all') return null
  return (
    <FilterChip
      label={label}
      value={filter.value === 'none' ? none : filter.value}
      onClear={() => filter.onChange('all')}
    />
  )
}

function StateChip({
  active,
  onClick,
  label,
  count,
  color,
}: {
  active: boolean
  onClick: () => void
  label: string
  count: number
  color?: string
}) {
  return (
    <button
      onClick={onClick}
      title={label}
      className={cn(
        'flex h-7 shrink-0 items-center justify-center gap-1.5 rounded-full border text-xs transition-all',
        active ? 'px-2.5' : 'px-2',
        active ? 'border-line-strong bg-hover text-fg' : 'border-transparent text-muted hover:bg-hover hover:text-fg',
      )}
      style={active && color ? { borderColor: `color-mix(in srgb, ${color} 50%, transparent)` } : undefined}
    >
      {color && (
        <span
          className="size-2 shrink-0 rounded-full"
          style={{
            backgroundColor: color,
            boxShadow: active ? `0 0 8px ${color}` : undefined,
          }}
        />
      )}
      {(active || !color) && <span className="font-medium">{label}</span>}
      <span className="data font-semibold" style={color ? { color } : undefined}>
        {count}
      </span>
    </button>
  )
}

/** Menú desplegable con los filtros de grupo, tipo de GPS y modelo, y la opción de agrupar */
function FilterMenu({
  groupNames,
  groupFilter,
  onGroupFilter,
  typeFilter,
  modelFilter,
  grouped,
  onGrouped,
}: {
  groupNames: Map<number, string>
  groupFilter: GroupFilter
  onGroupFilter: (f: GroupFilter) => void
  typeFilter: ValueFilterState
  modelFilter: ValueFilterState
  grouped: boolean
  onGrouped: (g: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const active = [groupFilter !== 'all', typeFilter.value !== 'all', modelFilter.value !== 'all', grouped].filter(
    Boolean,
  ).length

  const options = useMemo(
    () => [...groupNames.entries()].sort((a, b) => a[1].localeCompare(b[1], 'es', { numeric: true })),
    [groupNames],
  )

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', esc)
    }
  }, [open])

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        title="Filtros"
        className={cn(
          'relative flex size-9 items-center justify-center rounded-lg border transition-colors',
          open || active
            ? 'border-brand/50 bg-brand/10 text-brand'
            : 'border-line bg-elevated text-muted hover:text-fg',
        )}
      >
        <SlidersHorizontal className="size-4" />
        {active > 0 && (
          <span className="data absolute -right-1.5 -top-1.5 flex size-4 items-center justify-center rounded-full bg-brand text-[10px] font-bold text-brand-foreground">
            {active}
          </span>
        )}
      </button>

      {open && (
        <div className="glass absolute right-0 top-11 z-30 w-64 animate-fade-in space-y-4 rounded-xl p-3">
          {groupNames.size > 0 && (
            <div className="space-y-1.5">
              <Label htmlFor="group-filter">Grupo</Label>
              <Select
                id="group-filter"
                value={String(groupFilter)}
                onChange={(e) => {
                  const v = e.target.value
                  onGroupFilter(v === 'all' || v === 'none' ? v : Number(v))
                }}
              >
                <option value="all">Todos los grupos</option>
                {options.map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
                <option value="none">{NO_GROUP}</option>
              </Select>
            </div>
          )}
          <ValueFilterSelect
            id="type-filter"
            label="Tipo de GPS"
            all="Todos los tipos"
            none={NO_TYPE}
            filter={typeFilter}
          />
          <ValueFilterSelect
            id="model-filter"
            label="Modelo"
            all="Todos los modelos"
            none={NO_MODEL}
            filter={modelFilter}
          />
          <button
            onClick={() => onGrouped(!grouped)}
            className="flex w-full items-center gap-3 rounded-lg px-1 py-1 text-left text-sm hover:bg-hover"
          >
            <span
              className={cn(
                'flex size-4 shrink-0 items-center justify-center rounded border',
                grouped ? 'border-brand bg-brand text-brand-foreground' : 'border-line-strong',
              )}
            >
              {grouped && <Check className="size-3" strokeWidth={3} />}
            </span>
            <span>
              Agrupar la lista por grupo
              <span className="block text-xs text-muted">Secciones plegables con el total de cada grupo</span>
            </span>
          </button>
        </div>
      )}
    </div>
  )
}

/** Desplegable de un filtro por valor; no aparece si ninguna unidad tiene el dato */
function ValueFilterSelect({
  id,
  label,
  all,
  none,
  filter,
}: {
  id: string
  label: string
  all: string
  none: string
  filter: ValueFilterState
}) {
  const options = useMemo(
    () => [...filter.counts.entries()].sort((a, b) => a[0].localeCompare(b[0], 'es', { numeric: true })),
    [filter.counts],
  )
  if (options.length === 0) return null
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select id={id} value={filter.value} onChange={(e) => filter.onChange(e.target.value)}>
        <option value="all">{all}</option>
        {options.map(([value, count]) => (
          <option key={value} value={value}>
            {value} ({count})
          </option>
        ))}
        <option value="none">{none}</option>
      </Select>
    </div>
  )
}

const UnitListItem = memo(function UnitListItem({
  row: { unit, position, state },
  selected,
  onSelect,
}: {
  row: UnitRow
  selected: boolean
  onSelect: (id: number) => void
}) {
  const moving = state === 'moving' && position
  const [ref, inView] = useInView<HTMLLIElement>()
  const { address } = useAddress(position, { enabled: inView, precision: 3 })
  const device = deviceLabel(position?.protocol, unit.model)
  return (
    <li ref={ref}>
      <button
        onClick={() => onSelect(unit.id)}
        className={cn(
          'relative flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors',
          selected ? 'bg-brand/10' : 'hover:bg-hover',
        )}
      >
        {selected && <span className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-brand" />}
        <UnitAvatar state={state} category={toCategory(unit.category)} className="size-8 rounded-lg" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{unit.name}</div>
          <div className="truncate text-xs text-muted" title={address ?? undefined}>
            {address ?? <span style={{ color: STATE_META[state].color }}>{STATE_META[state].label}</span>}
          </div>
          {device && (
            <div className="truncate text-[11px] text-faint" title={device}>
              {device}
            </div>
          )}
        </div>
        <div className="shrink-0 text-right">
          {moving ? (
            <span className="data text-xs font-semibold" style={{ color: STATE_META.moving.color }}>
              {formatSpeed(position.speedKmh)}
            </span>
          ) : (
            <span className="data text-[11px] text-faint">{formatAgo(position?.time ?? unit.lastUpdate)}</span>
          )}
        </div>
      </button>
    </li>
  )
})
