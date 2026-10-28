import { Plus, Search } from 'lucide-react'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { Empty } from '@/features/reports/ui'
import { errorText } from '@/lib/errors'
import { cn } from '@/lib/utils'
import { DocumentForm } from './DocumentForm'
import { filterExpiries, parseStatuses, parseType, STATUS_ORDER, statusesParam, toggleStatus } from './expiries'
import { useExpiries, useRolloverInvalidate } from './hooks'
import type { ExpiryItem } from './service'
import { StatusBadge } from './StatusBadge'
import { daysText, docTypeMeta, DOC_TYPES, formatExpiry, STATUS_META } from './status'

type Missing = Extract<ExpiryItem, { kind: 'missing' }>

/** "Vencimientos": the documents of every vehicle the user can see, plus the ones still to be loaded */
export function ExpiriesPage() {
  const q = useExpiries()
  useRolloverInvalidate(q.data?.nextRolloverAt)
  const [params, setParams] = useSearchParams()
  const [query, setQuery] = useState('')
  const [adding, setAdding] = useState<Missing | null>(null)

  const statuses = parseStatuses(params.get('status'))
  const type = parseType(params.get('type'))
  // Filters live in the URL so the shell indicator can link to a filtered list
  const setFilter = (key: 'status' | 'type', value: string) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p)
        if (value) next.set(key, value)
        else next.delete(key)
        return next
      },
      { replace: true },
    )

  const filtered = q.data ? filterExpiries(q.data.items, { statuses, type, query }) : []
  const filtering = statuses.length > 0 || type !== '' || query.trim() !== ''
  const clear = () => {
    setQuery('')
    setParams({}, { replace: true })
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
        <div>
          <h1 className="text-lg font-semibold">Vencimientos</h1>
          <p className="text-xs text-muted">VTV, seguro y ANMAT de tus unidades, de lo más urgente a lo menos urgente.</p>
        </div>

        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <label className="relative min-w-0 flex-1 basis-48">
              <span className="sr-only">Buscar unidad</span>
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint" />
              <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar unidad" className="pl-9" />
            </label>
            <Select aria-label="Tipo de documento" value={type} onChange={(e) => setFilter('type', e.target.value)} className="w-auto basis-36">
              <option value="">Todos los tipos</option>
              {DOC_TYPES.map((t) => (
                <option key={t.type} value={t.type}>
                  {t.label}
                </option>
              ))}
            </Select>
          </div>
          <div role="group" aria-label="Estado" className="flex flex-wrap gap-1.5">
            {STATUS_ORDER.map((s) => {
              const on = statuses.includes(s)
              return (
                <button
                  key={s}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setFilter('status', statusesParam(toggleStatus(statuses, s)))}
                  className={cn(
                    'rounded-full border px-3 py-1.5 text-xs font-medium transition-colors max-sm:min-h-9',
                    on ? 'border-brand/50 bg-brand/15 text-brand' : 'border-line text-muted hover:border-line-strong hover:text-fg',
                  )}
                >
                  {STATUS_META[s].label}
                </button>
              )
            })}
          </div>
        </div>

        {q.isPending ? (
          <div className="flex justify-center p-8" role="status" aria-label="Cargando vencimientos">
            <Spinner />
          </div>
        ) : !q.data ? (
          <Empty>
            <div role="alert" className="space-y-3">
              <p>{errorText(q.error)}</p>
              <Button variant="outline" size="sm" onClick={() => void q.refetch()} disabled={q.isFetching}>
                Reintentar
              </Button>
            </div>
          </Empty>
        ) : (
          <>
            {/* A failed refresh keeps the rows on screen: stale data beats an empty page */}
            {q.isError && (
              <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs text-amber-200">
                <span>No se pudo actualizar.</span>
                <button type="button" className="font-medium text-brand hover:underline disabled:opacity-50" disabled={q.isFetching} onClick={() => void q.refetch()}>
                  Reintentar
                </button>
              </div>
            )}
            <p className="text-xs text-muted" aria-live="polite">
              {filtered.length === q.data.items.length ? `${filtered.length} filas` : `${filtered.length} de ${q.data.items.length} filas`}
            </p>
            {q.data.items.length === 0 ? (
              <Empty>No hay unidades para mostrar.</Empty>
            ) : filtered.length === 0 ? (
              <Empty>
                <div className="space-y-3">
                  <p>Ninguna fila coincide con los filtros.</p>
                  {filtering && (
                    <Button variant="outline" size="sm" onClick={clear}>
                      Limpiar filtros
                    </Button>
                  )}
                </div>
              </Empty>
            ) : (
              <ul className="space-y-2">
                {filtered.map((item) => (
                  <Row key={`${item.deviceId}-${item.type}`} item={item} canEdit={q.data.canEdit} onAdd={setAdding} />
                ))}
              </ul>
            )}
          </>
        )}
      </div>
      {adding && <DocumentForm deviceId={adding.deviceId} unitName={adding.deviceName} type={adding.type} availableTypes={[adding.type]} onClose={() => setAdding(null)} />}
    </div>
  )
}

function Row({ item, canEdit, onAdd }: { item: ExpiryItem; canEdit: boolean; onAdd: (m: Missing) => void }) {
  const label = docTypeMeta(item.type).label
  const days = item.kind === 'document' ? daysText(item.daysLeft) : null
  return (
    <li className="glass flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl p-3 sm:p-4" aria-label={`${item.deviceName} ${label}`}>
      <div className="min-w-0 flex-1 basis-44">
        <Link to={`/units/${item.deviceId}`} className="block truncate text-sm font-medium hover:text-brand hover:underline">
          {item.deviceName}
        </Link>
        <div className="text-xs text-muted">
          <span className="font-semibold text-fg">{label}</span>
          {item.kind === 'document' && (
            <>
              {' · '}
              {formatExpiry(item.expiresOn)}
              {days && <> · {days}</>}
            </>
          )}
        </div>
      </div>
      <StatusBadge status={item.status} />
      {item.kind === 'missing' && canEdit && (
        <Button variant="outline" size="sm" onClick={() => onAdd(item)} aria-label={`Agregar ${label} a ${item.deviceName}`}>
          <Plus />
          Agregar
        </Button>
      )}
    </li>
  )
}
