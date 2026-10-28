import { Circle, Link2, Pencil, Pentagon, Plus, Route, Search, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { Geofence, GeofenceShape } from '@/api'
import { Shell } from '@/components/Modal'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { GEOFENCE_DEFAULT_COLOR } from '@/components/map/geofences'
import { GeofenceAlerts } from './GeofenceAlerts'

const SHAPES: Record<GeofenceShape, { label: string; Icon: typeof Circle }> = {
  circle: { label: 'Círculo', Icon: Circle },
  polygon: { label: 'Polígono', Icon: Pentagon },
  line: { label: 'Ruta', Icon: Route },
}

interface Props {
  geofences: Geofence[] | undefined
  loading: boolean
  error: boolean
  onSelect: (geofence: Geofence) => void
  /** Usuario de solo lectura: ve crear, editar y asignar, pero al usarlos recibe un aviso en vez del editor */
  readonly: boolean
  onCreate: () => void
  onEdit: (geofence: Geofence) => void
  onAssign: (geofence: Geofence) => void
}

export const NO_PERMISSION_TEXT = 'No tenés permisos, pedile al administrador'

export function GeofenceList({ geofences, loading, error, onSelect, readonly, onCreate, onEdit, onAssign }: Props) {
  const [query, setQuery] = useState('')
  const [denied, setDenied] = useState(false)
  // Read-only users see the actions but never reach the editor or the assignment
  const guard =
    <A extends unknown[]>(action: (...args: A) => void) =>
    (...args: A) =>
      readonly ? setDenied(true) : action(...args)
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (geofences ?? [])
      .filter((g) => !q || g.name.toLowerCase().includes(q) || g.description?.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name, 'es', { numeric: true }))
  }, [geofences, query])

  return (
    <div className="flex h-full flex-col">
      <div className="flex gap-2 p-3">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint" />
          <Input
            placeholder="Buscar geocerca…"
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
        <Button size="icon" onClick={guard(onCreate)} title="Crear geocerca">
          <Plus />
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto border-t border-line">
        {loading ? (
          <div className="flex justify-center p-6">
            <Spinner />
          </div>
        ) : error ? (
          <p className="p-6 text-center text-sm text-muted">No se pudieron cargar las geocercas.</p>
        ) : visible.length === 0 ? (
          <p className="p-6 text-center text-sm text-muted">
            {geofences?.length ? 'No hay geocercas que coincidan.' : 'No hay geocercas cargadas.'}
          </p>
        ) : (
          <ul className="space-y-1 px-2 py-1">
            {visible.map((g) => {
              const { label, Icon } = SHAPES[g.shape]
              const color = g.color ?? GEOFENCE_DEFAULT_COLOR
              return (
                <li
                  key={g.id}
                  className="group relative rounded-xl border border-transparent transition-all hover:border-line hover:bg-hover"
                >
                  <button
                    onClick={() => onSelect(g)}
                    className="flex w-full items-center gap-3 px-2.5 py-2 pr-20 text-left"
                  >
                    <span
                      className="flex size-9 shrink-0 items-center justify-center rounded-xl"
                      style={{
                        color,
                        backgroundColor: `color-mix(in srgb, ${color} 14%, transparent)`,
                        boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${color} 40%, transparent)`,
                      }}
                      title={label}
                    >
                      <Icon className="size-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{g.name}</p>
                      <p className="truncate text-xs text-muted">{g.description ?? label}</p>
                    </div>
                  </button>
                  {/* Siempre visibles en pantallas táctiles; con mouse, al pasar por encima */}
                  <div className="absolute right-2 top-1/2 flex -translate-y-1/2 gap-1 transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100">
                    <Button variant="ghost" size="icon-sm" onClick={guard(() => onAssign(g))} title="Asignar unidades">
                      <Link2 />
                    </Button>
                    <Button variant="ghost" size="icon-sm" onClick={guard(() => onEdit(g))} title="Editar">
                      <Pencil />
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </div>
      <GeofenceAlerts readonly={readonly} />
      {denied && (
        <Shell title="Sin permisos" busy={false} onClose={() => setDenied(false)}>
          <p role="alert" className="text-sm">
            {NO_PERMISSION_TEXT}
          </p>
          <Button className="w-full" onClick={() => setDenied(false)}>
            Entendido
          </Button>
        </Shell>
      )}
      <div className="data border-t border-line px-3 py-2 text-[11px] text-faint">
        {visible.length} / {geofences?.length ?? 0} geocercas
      </div>
    </div>
  )
}
