import { useQuery } from '@tanstack/react-query'
import { Search } from 'lucide-react'
import { useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { api, type AuditAction } from '@/api'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { Empty, Field, Td, Th } from '@/features/reports/ui'
import { dayjs, formatDateTime } from '@/lib/format'
import { cn } from '@/lib/utils'
import {
  collectUsers,
  countDenied,
  deviceLabel,
  summarizeVisits,
  versioned,
  type Count,
} from './summary'
import { fetchVisits, type AuditVisit } from './visits'

const INPUT_FORMAT = 'YYYY-MM-DDTHH:mm'
const MAX_DAYS = 90
/** Filas que se dibujan por tabla */
const MAX_ROWS = 1000
/** El servicio devuelve como mucho esta cantidad de visitas */
const VISITS_CAP = 5000

const PRESETS = [
  { label: 'Hoy', range: () => [dayjs().startOf('day'), dayjs()] },
  { label: 'Últimos 7 días', range: () => [dayjs().subtract(7, 'day').startOf('day'), dayjs()] },
  { label: 'Últimos 30 días', range: () => [dayjs().subtract(30, 'day').startOf('day'), dayjs()] },
] as const

const ACTION_LABELS: Record<string, string> = {
  login: 'Inicio de sesión',
  logout: 'Cierre de sesión',
  report: 'Reporte',
  edit: 'Edición',
  link: 'Asignación',
  unlink: 'Desasignación',
  create: 'Alta',
  remove: 'Baja',
  command: 'Comando',
  denied: 'Denegado',
}

interface Range {
  from: string
  to: string
}

const defaultRange = (): Range => ({
  from: dayjs().subtract(7, 'day').startOf('day').format(INPUT_FORMAT),
  to: dayjs().format(INPUT_FORMAT),
})

type Tab = 'visits' | 'actions'

export function AuditPage() {
  const [from, setFrom] = useState(() => defaultRange().from)
  const [to, setTo] = useState(() => defaultRange().to)
  const [range, setRange] = useState<Range>(defaultRange)
  const [userId, setUserId] = useState('all')
  const [tab, setTab] = useState<Tab>('visits')

  const rangeError = (() => {
    const f = dayjs(from)
    const t = dayjs(to)
    if (!f.isValid() || !t.isValid()) return 'Fechas no válidas.'
    if (!t.isAfter(f)) return 'La fecha "hasta" debe ser posterior a "desde".'
    if (t.diff(f, 'day', true) > MAX_DAYS) return `El rango máximo es de ${MAX_DAYS} días.`
    return null
  })()

  const visitsQuery = useQuery({
    queryKey: ['audit-visits', range],
    queryFn: () => fetchVisits(dayjs(range.from).toDate(), dayjs(range.to).toDate()),
    staleTime: 60_000,
  })
  const actionsQuery = useQuery({
    queryKey: ['audit-actions', range],
    queryFn: () => api.getAuditActions(dayjs(range.from).toDate(), dayjs(range.to).toDate()),
    staleTime: 60_000,
  })

  const users = useMemo(
    () => collectUsers(visitsQuery.data ?? [], actionsQuery.data ?? []),
    [visitsQuery.data, actionsQuery.data],
  )
  const selected = userId === 'all' ? null : Number(userId)
  const visits = useMemo(
    () => (visitsQuery.data ?? []).filter((v) => selected === null || v.userId === selected),
    [visitsQuery.data, selected],
  )
  const actions = useMemo(
    () => (actionsQuery.data ?? []).filter((a) => selected === null || a.userId === selected),
    [actionsQuery.data, selected],
  )
  const summary = useMemo(() => summarizeVisits(visits), [visits])

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!rangeError) setRange({ from, to })
  }
  const fetching = visitsQuery.isFetching || actionsQuery.isFetching

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl space-y-4 p-3 sm:p-5">
        <form onSubmit={submit} className="glass space-y-3 rounded-2xl p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-base font-semibold">Auditoría</h2>
            <p className="text-xs text-muted">Quién ingresa a la plataforma, desde qué dispositivo y qué hace.</p>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button
                type="button"
                key={p.label}
                className="rounded-full border border-line bg-elevated px-2.5 py-1 text-xs font-medium text-muted transition-colors hover:border-brand/40 hover:text-brand"
                onClick={() => {
                  const [f, t] = p.range()
                  setFrom(f.format(INPUT_FORMAT))
                  setTo(t.format(INPUT_FORMAT))
                }}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1.2fr_auto] lg:items-end">
            <Field label="Desde" htmlFor="a-from">
              <Input id="a-from" type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} />
            </Field>
            <Field label="Hasta" htmlFor="a-to">
              <Input id="a-to" type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} />
            </Field>
            <Field label="Usuario" htmlFor="a-user">
              <Select id="a-user" value={userId} onChange={(e) => setUserId(e.target.value)}>
                <option value="all">Todos los usuarios</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Button type="submit" disabled={!!rangeError || fetching}>
              {fetching ? <Spinner className="text-current" /> : <Search />}
              Buscar
            </Button>
          </div>
          {rangeError && <p className="text-xs text-red-400">{rangeError}</p>}
        </form>

        <div className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-5">
          <Tile label="Dispositivos" ready={!!visitsQuery.data}>
            <Lines
              rows={[
                { label: 'Móvil', count: summary.mobile },
                { label: 'Tablet', count: summary.tablet },
                { label: 'Escritorio', count: summary.desktop },
              ]}
            />
          </Tile>
          <Tile label="Sistemas operativos" ready={!!visitsQuery.data}>
            <Lines rows={summary.topOs} />
          </Tile>
          <Tile label="Navegadores" ready={!!visitsQuery.data}>
            <Lines rows={summary.topBrowsers} />
          </Tile>
          <Tile label="App instalada" ready={!!visitsQuery.data}>
            <Lines
              rows={[
                { label: 'App (PWA)', count: summary.pwa },
                { label: 'Navegador', count: summary.browserMode },
              ]}
            />
          </Tile>
          <Tile label="Intentos denegados" ready={!!actionsQuery.data}>
            <div className={cn('data text-2xl font-semibold', countDenied(actions) > 0 && 'text-red-400')}>
              {countDenied(actions).toLocaleString('es-AR')}
            </div>
          </Tile>
        </div>

        <nav className="glass flex w-fit gap-1 rounded-xl p-1">
          {(
            [
              ['visits', 'Visitas'],
              ['actions', 'Acciones'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={cn(
                'rounded-lg px-3 py-1.5 text-xs font-medium transition-all',
                tab === key ? 'bg-brand/15 text-brand' : 'text-muted hover:text-fg',
              )}
            >
              {label}
            </button>
          ))}
        </nav>

        {tab === 'visits' ? (
          <Section query={visitsQuery} empty="Sin visitas en ese período.">
            {() => <VisitsTable visits={visits} capped={(visitsQuery.data?.length ?? 0) >= VISITS_CAP} />}
          </Section>
        ) : (
          <Section query={actionsQuery} empty="Sin acciones en ese período.">
            {() => <ActionsTable actions={actions} />}
          </Section>
        )}
      </div>
    </div>
  )
}

function Section({
  query,
  empty,
  children,
}: {
  query: { isPending: boolean; isError: boolean; error: Error | null; data: unknown[] | undefined }
  empty: string
  children: () => ReactNode
}) {
  if (query.isPending) {
    return (
      <Empty>
        <Spinner />
      </Empty>
    )
  }
  if (query.isError) return <Empty>No se pudo cargar: {query.error?.message}</Empty>
  if (!query.data?.length) return <Empty>{empty}</Empty>
  return children()
}

function Tile({ label, ready, children }: { label: string; ready: boolean; children: ReactNode }) {
  return (
    <div className="glass min-w-0 rounded-2xl p-3 sm:p-4">
      <div className="eyebrow">{label}</div>
      <div className="mt-1.5">{ready ? children : <span className="text-sm text-faint">—</span>}</div>
    </div>
  )
}

function Lines({ rows }: { rows: Count[] }) {
  if (rows.length === 0) return <span className="text-sm text-faint">Sin datos</span>
  return (
    <ul className="space-y-0.5 text-sm">
      {rows.map((r) => (
        <li key={r.label} className="flex items-baseline justify-between gap-2">
          <span className="truncate text-muted">{r.label}</span>
          <span className="data font-semibold">{r.count.toLocaleString('es-AR')}</span>
        </li>
      ))}
    </ul>
  )
}

function VisitsTable({ visits, capped }: { visits: AuditVisit[]; capped: boolean }) {
  if (visits.length === 0) return <Empty>Ese usuario no tiene visitas en el período.</Empty>
  return (
    <section className="glass overflow-hidden rounded-2xl">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="eyebrow text-left">
              <Th>Fecha</Th>
              <Th>Usuario</Th>
              <Th>Evento</Th>
              <Th>Dispositivo</Th>
              <Th>Sistema</Th>
              <Th>Navegador</Th>
              <Th>Modo</Th>
              <Th>IP</Th>
            </tr>
          </thead>
          <tbody>
            {visits.slice(0, MAX_ROWS).map((v) => (
              <tr key={v.id} className="border-t border-line hover:bg-hover">
                <Td className="data">{formatDateTime(v.ts)}</Td>
                <Td className="font-medium" title={v.name}>
                  {v.email || v.name}
                </Td>
                <Td>{v.kind === 'login' ? 'Inicio de sesión' : 'Apertura'}</Td>
                <Td title={[v.screen, v.language, v.timezone].filter(Boolean).join(' · ')}>{deviceLabel(v)}</Td>
                <Td>{versioned(v.os, v.osVersion)}</Td>
                <Td>{versioned(v.browser, v.browserVersion)}</Td>
                <Td>{v.standalone ? 'App (PWA)' : 'Navegador'}</Td>
                <Td className="data" title={v.userAgent}>
                  {v.ip ?? '—'}
                  {v.country && <span className="ml-1.5 text-faint">{v.country}</span>}
                </Td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Footnote shown={Math.min(visits.length, MAX_ROWS)} total={visits.length} capped={capped} />
    </section>
  )
}

function ActionsTable({ actions }: { actions: AuditAction[] }) {
  if (actions.length === 0) return <Empty>Ese usuario no tiene acciones en el período.</Empty>
  return (
    <section className="glass overflow-hidden rounded-2xl">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="eyebrow text-left">
              <Th>Fecha</Th>
              <Th>Usuario</Th>
              <Th>Acción</Th>
              <Th>Objeto</Th>
              <Th>IP</Th>
            </tr>
          </thead>
          <tbody>
            {actions.slice(0, MAX_ROWS).map((a) => (
              <tr key={a.id} className="border-t border-line hover:bg-hover">
                <Td className="data">{formatDateTime(a.time)}</Td>
                <Td className="font-medium">{a.userEmail || `Usuario ${a.userId}`}</Td>
                <Td className={cn(a.actionType === 'denied' && 'font-medium text-red-400')}>
                  {ACTION_LABELS[a.actionType] ?? a.actionType}
                </Td>
                <Td>
                  {a.objectType ? `${a.objectType}${a.objectId ? ` #${a.objectId}` : ''}` : '—'}
                </Td>
                <Td className="data">{a.ip ?? '—'}</Td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Footnote shown={Math.min(actions.length, MAX_ROWS)} total={actions.length} capped={false} />
    </section>
  )
}

function Footnote({ shown, total, capped }: { shown: number; total: number; capped: boolean }) {
  if (shown >= total && !capped) return null
  return (
    <p className="border-t border-line px-4 py-2 text-xs text-muted">
      {shown < total && `Se muestran ${shown.toLocaleString('es-AR')} de ${total.toLocaleString('es-AR')}. `}
      {capped && `El servicio devuelve como máximo ${VISITS_CAP.toLocaleString('es-AR')} visitas: acorte el período.`}
    </p>
  )
}
